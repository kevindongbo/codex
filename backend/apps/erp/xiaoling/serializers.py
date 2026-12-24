from rest_framework import serializers

from .models import SkillGrant
from .tasks import BUILTINS, StrictInput, validate_run


class CreateSkill(StrictInput):
    code = serializers.RegexField(r"^[a-z][a-z0-9-]{1,59}$")
    name = serializers.CharField(max_length=60, required=False)
    instruction = serializers.CharField(max_length=2000, required=False)

    def validate(self, data):
        role = BUILTINS.get(data["code"])
        if role:
            if "name" in data or "instruction" in data:
                raise serializers.ValidationError("内置智能体请使用启用按钮，不能覆盖其工作指令")
            data.update(name=role.name, instruction=role.instruction)
        elif not data.get("name") or not data.get("instruction"):
            raise serializers.ValidationError("请填写名称和工作指令")
        return data


class Expected(StrictInput):
    version = serializers.IntegerField(min_value=1)


class SwitchSkill(Expected):
    enabled = serializers.BooleanField()


class Revision(Expected):
    draft_revision = serializers.IntegerField(min_value=0)


class Draft(Revision):
    instruction = serializers.CharField(max_length=2000, required=False)
    from_version = serializers.IntegerField(min_value=1, required=False)

    def validate(self, data):
        if ("instruction" in data) == ("from_version" in data):
            raise serializers.ValidationError("请提供工作指令或历史版本号其中一项")
        return data


class Trial(Revision):
    input = serializers.CharField(max_length=12000)


class Recycle(StrictInput):
    confirmation = serializers.RegexField(r"^[0-9a-f]{64}$")


class Grant(Expected):
    member_id = serializers.UUIDField()
    level = serializers.ChoiceField(choices=[*SkillGrant.Level.values, "none"])


class Content(StrictInput):
    title = serializers.CharField(max_length=120)
    body = serializers.CharField(max_length=3000)
    source = serializers.CharField(max_length=240, allow_blank=True, default="")
    tags = serializers.CharField(max_length=240, allow_blank=True, default="")
    sku_id = serializers.UUIDField(allow_null=True, default=None)
    valid_until = serializers.DateField(allow_null=True, required=False)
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
    handoff_id = serializers.UUIDField(required=False)
    request_id = serializers.RegexField(r"^[a-zA-Z0-9_-]{1,80}$")
    skill = serializers.SlugField(max_length=60)
    task = serializers.SlugField(max_length=60)
    options = serializers.DictField(required=False)
    input = serializers.CharField(max_length=12000, allow_blank=True, default="")
    mode = serializers.ChoiceField(choices=("prompt",))
    market = serializers.ChoiceField(choices=("MY",), default="MY")
    language = serializers.ChoiceField(choices=("ms-MY",), default="ms-MY")
    attachment_ids = serializers.ListField(max_length=0, default=list)

    def validate(self, data):
        data = super().validate(data)
        if data["skill"] != "video-prompt" and len(data["input"]) > 2000:
            raise serializers.ValidationError("任务材料最多 2000 字")
        return validate_run(data)


class Selection(StrictInput):
    source_id = serializers.UUIDField()
    target = serializers.ChoiceField(choices=("video-prompt", "copywriting", "creator-ops"))
    shots = serializers.ListField(child=serializers.IntegerField(min_value=1, max_value=999),
                                  max_length=999, default=list)
    manual = serializers.CharField(max_length=12000, allow_blank=True, default="")
    excerpts = serializers.DictField(child=serializers.CharField(max_length=12000), default=dict)
    include_product = serializers.BooleanField(default=False)
    include_constraints = serializers.BooleanField(default=False)


class ConfirmHandoff(StrictInput):
    payload = serializers.DictField()


class PreviewInput(RunInput):
    mode = serializers.ChoiceField(choices=("chat",))


class SubmitInput(RunInput):
    mode = serializers.ChoiceField(choices=("prompt", "chat"))
    preview_id = serializers.RegexField(r"^[0-9a-f]{64}$", required=False)

    def validate(self, data):
        data = super().validate(data)
        if (data["mode"] == "chat") != ("preview_id" in data):
            raise serializers.ValidationError("请先预览并确认本次模型调用的资料和预留费用")
        return data


class PriceInput(StrictInput):
    version = serializers.IntegerField(min_value=0)
    enabled = serializers.BooleanField()
    provider_id = serializers.UUIDField(required=False)
    monthly_budget = serializers.DecimalField(max_digits=10, decimal_places=2, min_value=0, required=False)
    daily_limit = serializers.IntegerField(min_value=0, max_value=100000, allow_null=True, required=False)
    input_price = serializers.DecimalField(max_digits=10, decimal_places=6, min_value=0, required=False)
    cached_price = serializers.DecimalField(max_digits=10, decimal_places=6, min_value=0, required=False)
    output_price = serializers.DecimalField(max_digits=10, decimal_places=6, min_value=0, required=False)
    max_output_tokens = serializers.IntegerField(min_value=16, max_value=16384, required=False)
    timeout_seconds = serializers.IntegerField(min_value=1, max_value=120, required=False)

    def validate(self, data):
        if not data["enabled"] and set(data) == {"version", "enabled"}:
            return data
        if set(self.fields) - set(data) - {"daily_limit"}:
            raise serializers.ValidationError("请补全模型、预算、单价、输出上限及超时")
        if not data["input_price"] or not data["output_price"] or data["cached_price"] > data["input_price"]:
            raise serializers.ValidationError("输入与输出单价应大于零，缓存单价不能高于输入单价")
        return data


class ReconcileInput(StrictInput):
    call_id = serializers.UUIDField()
    input_tokens = serializers.IntegerField(min_value=0, max_value=100_000_000)
    cached_tokens = serializers.IntegerField(min_value=0, max_value=100_000_000)
    output_tokens = serializers.IntegerField(min_value=0, max_value=100_000_000)

    def validate(self, data):
        if data["cached_tokens"] > data["input_tokens"]:
            raise serializers.ValidationError("缓存用量不能大于输入总量")
        return data
