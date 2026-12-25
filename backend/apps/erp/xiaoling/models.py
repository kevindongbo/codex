"""Keep content data out of ERP inventory, purchasing and global sync signals."""
from django.db import models

from ..models import Membership, OrganizationScopedModel, TimeStampedModel


class Agent(OrganizationScopedModel):
    code = models.SlugField(max_length=60)
    name = models.CharField(max_length=60)
    enabled = models.BooleanField(default=True)
    archived = models.BooleanField(default=False)
    version = models.PositiveIntegerField(default=1)

    class Meta:
        constraints = [
            models.UniqueConstraint(fields=("organization", "code"), name="xl_org_agent_code")
        ]
        ordering = ("created_at", "pk")


class Skill(TimeStampedModel):
    agent = models.OneToOneField(Agent, related_name="skill", on_delete=models.CASCADE)
    instruction = models.TextField()
    version = models.PositiveIntegerField(default=1)
    draft_instruction = models.TextField(blank=True, default="")
    draft_revision = models.PositiveIntegerField(default=0)
    draft_origin = models.PositiveIntegerField(null=True)
    draft_tested_at = models.DateTimeField(null=True)


class SkillVersion(TimeStampedModel):
    """Append-only published instructions. A rollback also creates a new row."""
    skill = models.ForeignKey(Skill, on_delete=models.CASCADE, related_name="versions")
    number = models.PositiveIntegerField()
    instruction = models.TextField()
    author = models.ForeignKey(Membership, null=True, on_delete=models.SET_NULL)
    from_version = models.PositiveIntegerField(null=True)
    tested_at = models.DateTimeField(null=True)

    class Meta:
        ordering = ("-number",)
        constraints = [
            models.UniqueConstraint(fields=("skill", "number"), name="xl_skill_number")
        ]


class SkillGrant(TimeStampedModel):
    class Level(models.TextChoices):
        USE = "use", "使用"
        EDIT = "edit", "维护草稿"
        PUBLISH = "publish", "发布与撤回"
        MANAGE = "manage", "角色负责人"

    skill = models.ForeignKey(Skill, on_delete=models.CASCADE, related_name="grants")
    member = models.ForeignKey(Membership, on_delete=models.CASCADE)
    level = models.CharField(max_length=12, choices=Level.choices)

    class Meta:
        constraints = [
            models.UniqueConstraint(fields=("skill", "member"), name="xl_grant_member")
        ]


class KnowledgeBase(TimeStampedModel):
    skill = models.OneToOneField(Skill, related_name="library", on_delete=models.CASCADE)
    revision = models.PositiveIntegerField(default=0)


class KnowledgeItem(TimeStampedModel):
    library = models.ForeignKey(KnowledgeBase, on_delete=models.CASCADE, related_name="items")
    version = models.PositiveIntegerField(default=1)
    latest = models.ForeignKey("KnowledgeRevision", null=True, on_delete=models.SET_NULL, related_name="+")
    published = models.ForeignKey("KnowledgeRevision", null=True, on_delete=models.SET_NULL, related_name="+")
    deleted = models.BooleanField(default=False)

    class Meta:
        ordering = ("-updated_at", "pk")


class KnowledgeRevision(TimeStampedModel):
    item = models.ForeignKey(KnowledgeItem, on_delete=models.CASCADE, related_name="revisions")
    number = models.PositiveIntegerField()
    title = models.CharField(max_length=120)
    body = models.TextField()
    tags = models.CharField(max_length=240, blank=True)
    source = models.CharField(max_length=240, blank=True)
    # A historical scope must never cascade into ERP or become global if a SKU is retired.
    sku_id = models.UUIDField(null=True)
    valid_until = models.DateField(null=True, blank=True)

    class Meta:
        constraints = [
            models.UniqueConstraint(fields=("item", "number"), name="xl_item_number")
        ]


class ImportBatch(TimeStampedModel):
    """The preview binds a member and a snapshot without retaining the source files."""
    library = models.ForeignKey(KnowledgeBase, on_delete=models.CASCADE, related_name="imports")
    actor = models.ForeignKey(Membership, null=True, on_delete=models.SET_NULL)
    request_digest = models.CharField(max_length=64)
    preview_digest = models.CharField(max_length=64)
    selected = models.JSONField(default=list)
    report = models.JSONField(default=dict)
    confirmed_at = models.DateTimeField(null=True)
    withdrawn_at = models.DateTimeField(null=True)

    class Meta:
        ordering = ("-confirmed_at", "-pk")
        indexes = [models.Index(fields=("library", "confirmed_at"), name="xl_import_history")]


class ImportEntry(TimeStampedModel):
    batch = models.ForeignKey(ImportBatch, on_delete=models.CASCADE, related_name="entries")
    position = models.PositiveIntegerField()
    filename = models.CharField(max_length=120)
    location = models.CharField(max_length=80)
    source_key = models.CharField(max_length=64, db_index=True)
    revision = models.OneToOneField(KnowledgeRevision, on_delete=models.PROTECT, related_name="import_entry")
    previous_latest = models.ForeignKey(KnowledgeRevision, null=True, on_delete=models.PROTECT, related_name="+")
    previous_published = models.ForeignKey(KnowledgeRevision, null=True, on_delete=models.PROTECT, related_name="+")
    applied_version = models.PositiveIntegerField()
    reverted = models.BooleanField(default=False)

    class Meta:
        ordering = ("position",)
        constraints = [
            models.UniqueConstraint(fields=("batch", "position"), name="xl_import_position")
        ]


class SkillRun(TimeStampedModel):
    skill = models.ForeignKey(Skill, on_delete=models.CASCADE, related_name="runs")
    member = models.ForeignKey(Membership, on_delete=models.CASCADE)
    request_id = models.CharField(max_length=80)
    payload = models.JSONField()
    skill_version = models.PositiveIntegerField()
    kb_revision = models.PositiveIntegerField()
    prompt = models.TextField()
    citations = models.JSONField(default=list)
    adopted = models.BooleanField(default=False)
    deleted = models.BooleanField(default=False)

    class Meta:
        ordering = ("-created_at", "pk")
        constraints = [
            models.UniqueConstraint(fields=("member", "request_id"), name="xl_run_member_request")
        ]


class RunAssessment(TimeStampedModel):
    run = models.OneToOneField(SkillRun, on_delete=models.CASCADE, related_name="assessment")
    version = models.PositiveIntegerField(default=1)
    hit = models.BooleanField()
    correct = models.BooleanField(null=True)
    unsupported_claims = models.PositiveSmallIntegerField(null=True)

    def summary(self):
        return {"version": self.version, "hit": self.hit, "correct": self.correct,
                "unsupported_claims": self.unsupported_claims}


class Handoff(TimeStampedModel):
    """No copy of the source prompt, answer or transferred text in the preview table."""
    source = models.ForeignKey(SkillRun, on_delete=models.CASCADE, related_name="handoffs")
    target = models.ForeignKey(Skill, on_delete=models.CASCADE, related_name="incoming")
    scope_digest = models.CharField(max_length=64)
    preview_digest = models.CharField(max_length=64)
    material_digest = models.CharField(max_length=64)
    confirmed_at = models.DateTimeField(null=True)


class SkillEvent(TimeStampedModel):
    skill = models.ForeignKey(Skill, on_delete=models.CASCADE, related_name="events")
    actor = models.ForeignKey(Membership, null=True, on_delete=models.SET_NULL)
    action = models.CharField(max_length=40)
    object_id = models.UUIDField()
    version = models.PositiveIntegerField()


class ModelBinding(TimeStampedModel):
    skill = models.OneToOneField(Skill, on_delete=models.CASCADE, related_name="binding")
    provider = models.ForeignKey("erp.AIProviderConfig", null=True, on_delete=models.SET_NULL)
    model_name = models.CharField(max_length=160)
    provider_updated_at = models.DateTimeField()
    enabled = models.BooleanField(default=False)
    version = models.PositiveIntegerField(default=1)
    max_output_tokens = models.PositiveIntegerField()
    timeout_seconds = models.PositiveIntegerField()
    # USD per million tokens. A monthly ceiling is shared by all members of this Skill.
    input_price = models.DecimalField(max_digits=10, decimal_places=6)
    cached_price = models.DecimalField(max_digits=10, decimal_places=6)
    output_price = models.DecimalField(max_digits=10, decimal_places=6)
    monthly_budget = models.DecimalField(max_digits=10, decimal_places=2)
    # Per member, per Malaysian calendar day. Null leaves only the shared budget.
    daily_limit = models.PositiveIntegerField(null=True)


class ModelCall(TimeStampedModel):
    # Ledger survives deleting personal history and provider configuration.
    run = models.OneToOneField(SkillRun, null=True, on_delete=models.SET_NULL, related_name="call")
    skill = models.ForeignKey(Skill, on_delete=models.PROTECT, related_name="calls")
    log = models.OneToOneField("erp.AIInvocationLog", on_delete=models.PROTECT)
    month = models.DateField()
    binding_version = models.PositiveIntegerField()
    prices = models.JSONField()
    cached_tokens = models.PositiveIntegerField(default=0)
    held_nanos = models.PositiveBigIntegerField(default=0)
    cost_nanos = models.PositiveBigIntegerField(default=0)
    answer = models.JSONField(null=True)
    reconciled_at = models.DateTimeField(null=True)

    class Meta:
        indexes = [models.Index(fields=["skill", "month"], name="xl_usage_month")]
