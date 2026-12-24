"""Read user-selected UTF-8 text in memory. Never open paths or interpret file instructions."""
import csv
import io
import json
import re
import unicodedata
from collections import Counter
from pathlib import PurePath

from rest_framework import serializers

from .tasks import StrictInput

MAX_FILES = 8
MAX_FILE_BYTES = 256 * 1024
MAX_BATCH_BYTES = 512 * 1024
MAX_ROWS = 200
EXTENSIONS = {".txt", ".md", ".markdown", ".csv", ".json"}
ALIASES = {
    "编号": "key", "id": "key", "标题": "title", "正文": "body", "内容": "body", "content": "body",
    "标签": "tags", "来源": "source", "有效至": "valid_until", "有效期": "valid_until",
}
FIELDS = {"key", "title", "body", "source", "tags", "valid_until", "sku"}
CONTROL = re.compile(r"[\x00-\x08\x0b\x0c\x0e-\x1f\x7f\ud800-\udfff]")


def normalized(value):
    return " ".join(unicodedata.normalize("NFKC", value).split())


class Upload(StrictInput):
    name = serializers.CharField(max_length=120)
    content = serializers.CharField(trim_whitespace=False, max_length=MAX_FILE_BYTES)

    def to_internal_value(self, data):
        if not isinstance(data, dict) or not isinstance(data.get("content"), str):
            raise serializers.ValidationError("文件内容必须是 UTF-8 文本")
        return super().to_internal_value(data)

    def validate(self, data):
        name, content = data["name"], data["content"]
        if (re.search(r'[/\\:\x00-\x1f\x7f]', name) or name.startswith(".")
                or PurePath(name).suffix.lower() not in EXTENSIONS):
            raise serializers.ValidationError("文件名不能带路径，只支持 TXT、Markdown、CSV 和 JSON")
        if CONTROL.search(content) or not content.lstrip("\ufeff").strip():
            raise serializers.ValidationError("文件为空或包含不支持的控制字符")
        if len(content.encode("utf-8")) > MAX_FILE_BYTES:
            raise serializers.ValidationError("单个文件不能超过 256 KiB")
        return data


class Selection(StrictInput):
    files = Upload(many=True, allow_empty=False, max_length=MAX_FILES)
    sku_id = serializers.UUIDField(allow_null=True, default=None)

    def validate(self, data):
        files = data["files"]
        if sum(len(f["content"].encode("utf-8")) for f in files) > MAX_BATCH_BYTES:
            raise serializers.ValidationError("每批文件合计不能超过 512 KiB")
        if len({normalized(f["name"]).casefold() for f in files}) != len(files):
            raise serializers.ValidationError("本批存在同名文件，请先改名")
        return data


class Confirm(Selection):
    selected = serializers.ListField(child=serializers.IntegerField(min_value=1, max_value=MAX_ROWS),
                                     allow_empty=False, max_length=MAX_ROWS)

    def validate_selected(self, values):
        if len(set(values)) != len(values):
            raise serializers.ValidationError("选择的条目重复")
        return sorted(values)


class Operation(StrictInput):
    confirmation = serializers.RegexField(r"^[0-9a-f]{64}$")


def paragraphs(text, markdown):
    """Keep paragraph bodies together, including blank lines inside Markdown fences."""
    heading, block, fence = "", [], ""
    positions = Counter()
    number = 0
    for raw in [*text.splitlines(), ""]:
        line = raw.strip()
        title = re.fullmatch(r"#{1,6}\s+(.+)", line) if markdown and not fence else None
        if (title or (not line and not fence)) and block:
            number += 1
            positions[heading] += 1
            yield number, heading, positions[heading], "\n".join(block).strip()
            block = []
        if title:
            heading = title[1].rstrip("#").strip()
            continue
        if markdown and line.startswith(("\x60\x60\x60", "~~~")):
            if not fence:
                fence = line[:3]
            elif line.startswith(fence):
                fence = ""
        if line or fence:
            block.append(raw)
    if block:
        yield number + 1, heading, positions[heading] + 1, "\n".join(block).strip()


def text_rows(text, markdown):
    for number, heading, ordinal, body in paragraphs(text, markdown):
        parts = [body[i:i + 3000].strip() for i in range(0, len(body), 3000)]
        for part, value in enumerate(parts, 1):
            if not value:
                continue
            location = f"第 {number} 段"
            if len(parts) > 1:
                location += f" · {part}/{len(parts)}"
            label = heading or body.splitlines()[0][:48]
            title = label[:100] + (f" · {ordinal}" if heading and ordinal > 1 else "")
            if len(parts) > 1:
                title += f" ({part}/{len(parts)})"
            yield location, ["paragraph", normalized(heading), ordinal, part], {"title": title, "body": value}


def unique_object(pairs):
    obj = dict(pairs)
    if len(pairs) != len(obj):
        raise ValueError("duplicate JSON key")
    return obj


def records(text, ext):
    if ext == ".json":
        data = json.loads(text, object_pairs_hook=unique_object)
        if not isinstance(data, list):
            data = [data]
        for i, row in enumerate(data, 1):
            yield f"第 {i} 项", row
    else:
        reader = csv.reader(io.StringIO(text, newline=""), strict=True)
        header = next(reader, [])
        if len(set(header)) != len(header):
            raise ValueError("duplicate header")
        while True:
            line = reader.line_num + 1
            row = next(reader, None)
            if row is None:
                break
            if row and any(cell.strip() for cell in row):
                yield f"第 {line} 行", dict(zip(header, row)) if len(row) == len(header) else None


def structured_rows(text, ext):
    for location, row in records(text, ext):
        fields = {}
        if isinstance(row, dict):
            for key, value in row.items():
                key = key.strip().lower()
                key = ALIASES.get(key, key)
                if key == "tags" and isinstance(value, list) and all(isinstance(t, str) for t in value):
                    value = "、".join(value)
                if key == "key" and type(value) is int:
                    value = str(value)
                if value is None and key in ("valid_until", "tags", "source", "sku"):
                    value = ""
                if (key not in FIELDS or key in fields or not isinstance(value, str)
                        or CONTROL.search(value)):
                    fields = {}
                    break
                fields[key] = value.strip()
        if not fields.get("title") or not fields.get("body"):
            yield location, None, "请检查标题、正文、列数和字段名，不支持额外字段"
            continue
        explicit = fields.pop("key", "")
        if len(explicit) > 120:
            yield location, None, "编号最长 120 字"
            continue
        yield location, ["key" if explicit else "title", normalized(explicit or fields["title"])], fields


def split_files(files):
    output = []
    for file in files:
        name = file["name"]
        ext = PurePath(name).suffix.lower()
        text = file["content"].removeprefix("\ufeff").replace("\r\n", "\n").replace("\r", "\n")
        rows = text_rows(text, ext != ".txt") if ext in (".txt", ".md", ".markdown") else structured_rows(text, ext)
        start = len(output)
        try:
            for location, key, fields in rows:
                output.append((name, location, key, fields))
                if len(output) > MAX_ROWS:
                    raise serializers.ValidationError("本批拆分后超过 200 条，请分批导入")
        except (csv.Error, ValueError, RecursionError):
            # A truncated or malformed file must not offer its apparently valid prefix.
            del output[start:]
            output.append((name, "文件", None, "文件格式有误，请检查 CSV 引号或 JSON 结构"))
        if start == len(output):
            output.append((name, "文件", None, "没有可导入的正文"))
        if len(output) > MAX_ROWS:
            raise serializers.ValidationError("本批拆分后超过 200 条，请分批导入")
    return output
