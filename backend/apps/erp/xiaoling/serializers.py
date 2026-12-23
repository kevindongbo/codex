from rest_framework import serializers

from .models import SkillGrant


class StrictInput(serializers.Serializer):
    def to_internal_value(self, data):
        if isinstance(data, dict) and set(data).difference(self.fields):
            raise serializers.ValidationError({"detail": "包含不支持的字段，请刷新页面后重试"})
        return super().to_internal_value(data)


class CreateSkill(StrictInput):
    code = serializers.RegexField(r"^[a-z][a-z0-9-]{1,59}$")
    name = serializers.CharField(max_length=60, required=False)
    instruction = serializers.CharField(max_length=2000, required=False)

    def validate(self, data):
        if data["code"] == "copywriting":
            data["name"] = "标题文案"
            data["instruction"] = (
                "你负责马来西亚 TikTok 商品标题。根据已核实的商品信息，写三条角度不同的标题。"
                "使用自然的马来西亚马来语，每条单独一行。不要虚构销量、功效、折扣或价格，"
                "把缺少依据的信息单独列为待核实项。"
            )
        elif data["code"] in {"short-video", "creator-ops", "video-prompt"}:
            raise serializers.ValidationError("该标识已为后续内置智能体保留")
        elif not data.get("name") or not data.get("instruction"):
            raise serializers.ValidationError("请填写名称和工作指令")
        return data


class Expected(StrictInput):
    version = serializers.IntegerField(min_value=1)


class SwitchSkill(Expected):
    enabled = serializers.BooleanField()


class Grant(Expected):
    member_id = serializers.UUIDField()
    level = serializers.ChoiceField(choices=[*SkillGrant.Level.values, "none"])


class Content(StrictInput):
    title = serializers.CharField(max_length=120)
    body = serializers.CharField(max_length=3000)
    source = serializers.CharField(max_length=240, allow_blank=True, default="")
    tags = serializers.CharField(max_length=240, allow_blank=True, default="")
    sku_id = serializers.UUIDField(allow_null=True, default=None)
    publish = serializers.BooleanField(default=False)


class EditContent(Content, Expected):
    pass


class Query(StrictInput):
    input = serializers.CharField(max_length=2000, allow_blank=True, default="")
    product_id = serializers.UUIDField(allow_null=True, default=None)
    sku_id = serializers.UUIDField(allow_null=True, default=None)

    def validate(self, data):
        if bool(data["sku_id"]) != bool(data["product_id"]):
            raise serializers.ValidationError("商品和 SKU 必须同时选择")
        if not data["input"] and not data["sku_id"]:
            raise serializers.ValidationError("请选择商品或输入任务材料")
        return data


class RunInput(Query):
    request_id = serializers.RegexField(r"^[a-zA-Z0-9_-]{1,80}$")
    skill = serializers.SlugField(max_length=60)
    task = serializers.ChoiceField(choices=("product_title", "custom"))
    mode = serializers.ChoiceField(choices=("prompt",))
    market = serializers.ChoiceField(choices=("MY",), default="MY")
    language = serializers.ChoiceField(choices=("ms-MY",), default="ms-MY")
    attachment_ids = serializers.ListField(max_length=0, default=list)

    def validate(self, data):
        data = super().validate(data)
        expected = "product_title" if data["skill"] == "copywriting" else "custom"
        if data["task"] != expected:
            raise serializers.ValidationError("任务与智能体不匹配")
        return data
