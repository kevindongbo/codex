"""Server-owned Skill definitions. The UI gets form metadata, never the stored instruction."""
from dataclasses import dataclass
from decimal import Decimal

from rest_framework import serializers

from . import briefs


class StrictInput(serializers.Serializer):
    def to_internal_value(self, data):
        if isinstance(data, dict) and set(data).difference(self.fields):
            raise serializers.ValidationError({"detail": "包含不支持的字段，请刷新页面后重试"})
        return super().to_internal_value(data)


class VideoOptions(StrictInput):
    duration_seconds = serializers.IntegerField(label="时长（秒）", min_value=1, max_value=600, initial=15)
    aspect_ratio = serializers.ChoiceField(
        label="画幅", choices=("9:16", "16:9", "1:1", "4:5"), default="9:16",
    )
    voiceover = serializers.ChoiceField(label="口播", choices=tuple(briefs.VOICES.items()), default="ms-MY")
    subtitles = serializers.ChoiceField(label="字幕", choices=tuple(briefs.SUBTITLES.items()), default="none")


class ScriptOptions(VideoOptions):
    scene = serializers.CharField(label="拍摄场景", max_length=200, help_text="例如，早高峰的公交站")
    audience = serializers.CharField(label="目标受众", max_length=120, allow_blank=True, default="")
    constraints = serializers.CharField(
        label="拍摄限制", max_length=600, allow_blank=True, default="", help_text="例如，手机手持，保持包带和五金不变",
    )


class ShotOptions(VideoOptions):
    constraints = serializers.CharField(
        label="人物、产品及动作限制", max_length=800, help_text="例如，全程同一人物、同一款包，翻面时不可换包",
    )
    script_version = serializers.CharField(label="脚本版本", max_length=60, allow_blank=True, default="")
    focus_shot = serializers.IntegerField(label="仅重做镜号", min_value=1, max_value=999, required=False)
    tool = serializers.CharField(label="目标工具", max_length=100, allow_blank=True, default="")
    negative_mode = serializers.ChoiceField(
        label="负面提示词", choices=(("separate", "独立列出"), ("merged", "并入约束段")), default="separate",
    )
    references = serializers.CharField(
        label="参考素材与用途", max_length=500, allow_blank=True, default="", help_text="仅描述拟用素材，未上传图片",
    )


class CreatorOptions(StrictInput):
    stage = serializers.ChoiceField(label="合作阶段", choices=tuple(briefs.STAGES.items()), initial="reply")
    goal = serializers.CharField(
        label="跟进目标", max_length=240, allow_blank=True, default="", help_text="例如，询问偏好的款式与颜色",
    )
    commission_percent = serializers.DecimalField(
        label="已核实佣金（%）", max_digits=5, decimal_places=2, min_value=Decimal("0"),
        max_value=Decimal("100"), required=False, coerce_to_string=True,
    )
    commission_until = serializers.DateField(label="佣金有效至", required=False)
    sample_policy = serializers.ChoiceField(label="已核实样品条件", choices=tuple(briefs.SAMPLES.items()), default="unknown")
    sample_until = serializers.DateField(label="样品条件有效至", required=False)


@dataclass(frozen=True)
class Role:
    name: str
    task: str
    summary: str
    instruction: str
    options: type = StrictInput


BUILTINS = {
    "copywriting": Role(
        "标题文案", "product_title", "用已核实的商品卖点准备三条马来语标题。",
        "你负责马来西亚 TikTok 商品标题。根据已核实的商品信息，写三条角度不同的标题。"
        "使用自然的马来西亚马来语，每条单独一行。不要虚构销量、功效、折扣或价格，"
        "把缺少依据的信息单独列为待核实项。",
    ),
    "short-video": Role(
        "短视频脚本", "script", "按片长拆分镜头，安排动作、口播和现场声音。",
        "你是马来西亚 TikTok 短视频编导。写自然生活化的拍摄脚本，前三秒用动作引出真实需求。"
        "每镜按镜号、起止时间、画面、主体动作、运镜、口播、环境音与音效列出，最后列拍摄检查项。"
        "时间从零开始，连续且无重叠，所有镜头时长之和必须等于指定总时长。"
        "保留已确认的商品结构，不虚构功能、价格或效果。", ScriptOptions,
    ),
    "creator-ops": Role(
        "达人运营", "creator_reply", "理解达人回复，核对合作条件，拟写马来语私信。",
        "你负责马来西亚 TikTok 达人沟通。按合作阶段给出意图、匹配依据和中文释义，"
        "单独列出可复制的马来语私信草稿、内部待核实项和下一步。不要把内部备注放进私信。"
        "只有本次明确核实且仍有效的结构化条件可以报价，示例数字、来信和知识模板不代表承诺。"
        "遇到冲突先标记待核实，缺信息不推断成交能力。不要输出联系方式，不代发消息或安排寄样。", CreatorOptions,
    ),
    "video-prompt": Role(
        "视频提示词", "shot_prompts", "按原分镜生成逐镜提示词，保留时码和产品约束。",
        "你负责把已确认的脚本转换为视频生成工具使用的文本。先列全局设定，再按原镜号和原始时间"
        "写正向提示词，逐镜说明场景、主体动作、镜头运动、光线、对白和环境声。"
        "最后给出参考图用途与缺项、负面约束和相邻镜头连续性检查。不得假装看过未提供的素材。"
        "只输出文本，不向任何平台提交。", ShotOptions,
    ),
}


def task_for(code):
    return BUILTINS[code].task if code in BUILTINS else "custom"


def option_fields(code):
    """Derive browser controls from the same allowlist used by RunInput."""
    if code not in BUILTINS:
        return []
    fields = []
    for key, field in BUILTINS[code].options().fields.items():
        initial = field.initial if field.default is serializers.empty else field.default
        item = {"name": key, "label": field.label, "required": field.required, "initial": initial,
                "placeholder": field.help_text or ""}
        if isinstance(field, serializers.ChoiceField):
            item.update(type="select", choices=list(field.choices.items()))
        elif isinstance(field, serializers.DateField):
            item.update(type="date")
        elif isinstance(field, (serializers.IntegerField, serializers.DecimalField)):
            item.update(type="number", min=field.min_value, max=field.max_value,
                        step="0.01" if isinstance(field, serializers.DecimalField) else "1")
        else:
            item.update(type="text", maxlength=field.max_length)
        fields.append(item)
    return fields


def validate_run(data):
    code = data["skill"]
    if data["task"] != task_for(code):
        raise serializers.ValidationError("任务与智能体不匹配")
    role = BUILTINS.get(code)
    schema = role.options if role else StrictInput
    options = schema(data=data.get("options", {}))
    if not options.is_valid():
        first = next(iter(options.errors))
        label = options.fields[first].label if first in options.fields else "任务参数"
        raise serializers.ValidationError({"detail": f"请检查{label}，{options.errors[first][0]}"})
    if options.fields:
        data["options"] = dict(options.data)
    else:
        data.pop("options", None)
    if code == "video-prompt":
        briefs.validate_shots(data["input"], data["options"], selected=bool(data.get("handoff_id")))
    if code == "creator-ops":
        if not data["input"]:
            raise serializers.ValidationError("请填写合作问题或脱敏后的来信")
        data["input"] = briefs.redact(data["input"])
        data["options"]["goal"] = briefs.redact(data["options"]["goal"])
    return data
