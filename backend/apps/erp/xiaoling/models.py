"""Keep content data out of ERP inventory, purchasing and global sync signals."""
from django.db import models

from ..models import Membership, OrganizationScopedModel, TimeStampedModel


class Agent(OrganizationScopedModel):
    code = models.SlugField(max_length=60)
    name = models.CharField(max_length=60)
    enabled = models.BooleanField(default=True)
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


class SkillGrant(TimeStampedModel):
    class Level(models.TextChoices):
        USE = "use", "使用"
        EDIT = "edit", "维护草稿"
        PUBLISH = "publish", "发布与撤回"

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


class SkillEvent(TimeStampedModel):
    skill = models.ForeignKey(Skill, on_delete=models.CASCADE, related_name="events")
    actor = models.ForeignKey(Membership, null=True, on_delete=models.SET_NULL)
    action = models.CharField(max_length=40)
    object_id = models.UUIDField()
    version = models.PositiveIntegerField()
