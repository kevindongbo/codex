"""Prompt-only checks for the MY operation. No external calls, files or side effects."""
import re
from dataclasses import dataclass, field
from datetime import date
from decimal import Decimal
from zoneinfo import ZoneInfo

from django.utils import timezone
from rest_framework.exceptions import ValidationError


MY = ZoneInfo("Asia/Kuala_Lumpur")
VOICES = {"ms-MY": "自然马来语口播", "none": "无口播"}
SUBTITLES = {"none": "无字幕", "ms-MY": "马来语字幕"}
STAGES = {
    "screen": "达人筛选", "invite": "首次邀约", "reply": "回复理解",
    "sample": "寄样跟进", "post": "发布跟进",
}
SAMPLES = {"unknown": "待核实", "free": "免费样品", "paid": "付费样品", "none": "不提供样品"}


def today():
    return timezone.localdate(timezone=MY)


# Secondary protection for common identifiers. Always request de-identified material.
_CONTACT = re.compile(
    r"(?i)(?:https?://|www\.|wa\.me/)\S+|[\w.+-]*@[\w.-]+|\+?\d(?:[\s().-]*\d){7,}"
)


def redact(value):
    return _CONTACT.sub("［联系方式已隐藏］", value)


@dataclass
class Brief:
    lines: list = field(default_factory=list)
    warnings: list = field(default_factory=list)
    missing: list = field(default_factory=list)


# A line may carry its original shot number, e.g. "02 | 3–7.5s | 近景".
_SHOT = re.compile(
    r"(?:(?:镜头?|#)?\s*(?P<id>\d{1,3})\s*(?:[|｜、:：]|\.(?=\s))\s*)?"
    r"(?P<start>\d{1,3}(?:\.\d{1,3})?)\s*(?:秒|s)?\s*(?:-|–|—|~|～|至)\s*"
    r"(?P<end>\d{1,3}(?:\.\d{1,3})?)\s*(?:秒|s)?(?:\s*[|｜:：]\s*|\s+)(?P<body>.+)",
    re.I,
)


def validate_shots(text, options, *, selected=False):
    previous = Decimal(0)
    ids = set()
    timeline = []
    for line in filter(None, map(str.strip, text.splitlines())):
        number = len(ids) + 1
        match = _SHOT.fullmatch(line)
        if not match or not match["body"].strip(" ｜|"):
            raise ValidationError(f"第 {number} 行格式有误，请按「01 | 0-3 | 画面动作」逐行填写")
        shot = int(match["id"] or number)
        if shot < 1 or shot in ids:
            raise ValidationError(f"第 {number} 行镜号无效或重复")
        ids.add(shot)
        start, end = Decimal(match["start"]), Decimal(match["end"])
        if selected and (not match["id"] or start < previous or end > options["duration_seconds"] or end <= start):
            raise ValidationError("交接分镜必须带原镜号，按原时码排列且不超出总时长")
        if not selected and (start != previous or end <= start):
            raise ValidationError(f"第 {number} 行时间有重叠或空档，请从 {previous} 秒开始并检查结束时间")
        previous = end
        timeline.append((shot, start, end))
    if not ids or (not selected and previous != options["duration_seconds"]):
        raise ValidationError("分镜需从 0 秒连续到所填总时长，请核对最后一镜")
    if "focus_shot" in options and options["focus_shot"] not in ids:
        raise ValidationError("指定的重做镜号不在分镜中")
    return timeline


def _video(options, shots):
    duration = options["duration_seconds"]
    voice, captions = VOICES[options["voiceover"]], SUBTITLES[options["subtitles"]]
    result = Brief([f"总时长 {duration} 秒，画幅 {options['aspect_ratio']}，{voice}，{captions}。"])
    if options["voiceover"] != "none" and options["subtitles"] == "none":
        result.lines.append("保留马来语口播，画面不叠加字幕。")
    if options["constraints"]:
        result.lines.append("锁定要求 · " + options["constraints"])
    if not shots:
        result.lines.append("场景 · " + options["scene"])
        if options["audience"]:
            result.lines.append("受众 · " + options["audience"])
        # Suggest continuous beats without fixing the number of actual shots.
        cuts = (0, min(3, duration // 3), duration * 4 // 5, duration)
        beats = [
            f"{a}–{b}秒 {label}" for a, b, label in zip(cuts, cuts[1:], ("开场", "使用场景与展示", "自然收尾"))
            if b > a
        ]
        result.lines.append("建议节奏（可细分镜头） · " + " / ".join(beats))
        return result

    result.lines.extend([
        "脚本版本 · " + (options["script_version"] or "以本次粘贴的分镜为准"),
        "目标工具 · " + (options["tool"] or "通用格式，不假设工具支持特定参数"),
        "负面提示词独立列出。" if options["negative_mode"] == "separate" else "把负面提示词并入约束段，不另设负面栏。",
    ])
    if options["references"]:
        result.lines.append("计划使用的参考素材 · " + options["references"])
    else:
        result.missing.append("参考素材与用途")
        result.lines.append("未提供参考素材，请列出需要补充的参考图与用途。")
    if "focus_shot" in options:
        result.lines.append(f"仅重做第 {options['focus_shot']} 镜，其他已确认镜头和原时间保持不变。")
    return result


def _expired(options, key, day):
    return bool(options.get(key) and date.fromisoformat(options[key]) < day)


def expired_since(options, created_at, day):
    """A formerly valid offer must not be copied via history after midnight."""
    original = timezone.localdate(created_at, MY)
    return any(
        present and _expired(options, key, day) and not _expired(options, key, original)
        for present, key in (
            ("commission_percent" in options, "commission_until"),
            (options.get("sample_policy", "unknown") != "unknown", "sample_until"),
        )
    )


def _creator(text, options, day):
    stage = options["stage"]
    result = Brief(["合作阶段 · " + STAGES[stage]])
    if options["goal"]:
        result.lines.append("跟进目标 · " + options["goal"])
    if stage == "reply" and re.fullmatch(r"nak[\s.!?。！？]*", text, re.I):
        result.lines.extend([
            "“Nak”表示有意愿，尚未确认佣金、寄样或正式合作。先询问偏好的款式。",
            "可参考这句马来语草稿（只供内部审核）\nTerima kasih! Boleh saya tahu awak berminat dengan pilihan yang mana?",
        ])
    if stage == "screen":
        result.lines.append("将匹配依据和缺失数据分开列出，不根据单句回复推测销量。")
    for label, value, expiry in (
        ("佣金", options.get("commission_percent", "") and options["commission_percent"] + "%", "commission_until"),
        ("样品政策", SAMPLES[options["sample_policy"]] if options["sample_policy"] != "unknown" else "", "sample_until"),
    ):
        if value and not _expired(options, expiry, day):
            until = f"（有效至 {options[expiry]}）" if options.get(expiry) else ""
            result.lines.append(f"已核实{label} · {value}{until}")
        else:
            result.missing.append(label)
            if _expired(options, expiry, day):
                result.warnings.append(f"{label}已过期，已排除，请重新核实")
            result.lines.append(f"{label}待核实，私信不得承诺或引用示例条件。")
    return result


def build(data, day):
    task = data["task"]
    options = data.get("options", {})
    if task in ("script", "shot_prompts"):
        result = _video(options, task == "shot_prompts")
        if data.get("handoff_id"):
            result.lines.append("仅处理本次交接的镜头，保留原镜号与时码，不补齐其余时段。")
        return result
    if task == "creator_reply":
        return _creator(data["input"], options, day)
    return Brief()
