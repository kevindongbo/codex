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
