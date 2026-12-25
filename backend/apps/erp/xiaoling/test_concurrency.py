"""Competing requests use separate sessions and database connections, never live providers."""
from concurrent.futures import ThreadPoolExecutor
from threading import Barrier, Event

from django.db import connections
from django.test import TransactionTestCase, skipUnlessDBFeature
from rest_framework.test import APIClient

from . import test_chat, tests
from .models import KnowledgeItem, KnowledgeRevision, SkillRun


@skipUnlessDBFeature("has_select_for_update")
class RowLockTests(TransactionTestCase):
    setUp = test_chat.ChatTests.setUp
    as_user = tests.XiaolingTests.as_user
    send = tests.XiaolingTests.send
    grant = tests.XiaolingTests.grant
    add = tests.XiaolingTests.add
    configure = test_chat.ChatTests.configure
    confirm = test_chat.ChatTests.confirm
    request_data = test_chat.ChatTests.request_data

    @staticmethod
    def request(user, method, path, body, gate=None):
        try:
            client = APIClient()
            client.force_authenticate(user=user)
            if gate:
                gate.wait(timeout=15)
            result = getattr(client, method)("/api/xiaoling/" + path, data=body, format="json")
            return result.status_code, result.json()
        finally:
            connections.close_all()

    def race(self, left, right):
        gate = Barrier(2)
        with ThreadPoolExecutor(max_workers=2) as pool:
            workers = [pool.submit(self.request, *args, gate) for args in (left, right)]
            return sorted(f.result(timeout=30)[0] for f in workers)

    def test_two_editors_cannot_overwrite_a_newer_revision(self):
        self.grant("edit")
        item = self.add("原稿")
        path = "items/" + item["id"] + "/"
        def edit(user, body):
            return user, "patch", path, {"title": "拍摄", "body": body, "version": 1}
        self.assertEqual(self.race(edit(self.owner, "甲稿"), edit(self.person, "乙稿")), [200, 409])
        current = KnowledgeItem.objects.get(pk=item["id"])
        self.assertEqual(current.version, 2)
        self.assertEqual(current.published.body, "原稿")
        self.assertEqual(KnowledgeRevision.objects.count(), 2)

    def test_double_confirm_and_opposite_batch_actions(self):
        data = {"files": [{"name": "demo.txt", "content": "模拟条目"}]}
        plan = self.send("skills/copywriting/imports/", data, 201)
        path = f"imports/{plan['id']}/"
        confirm = self.owner, "post", path + "confirm/", {**data, "selected": [1]}
        self.assertEqual(self.race(confirm, confirm), [200, 200])
        self.assertEqual(KnowledgeItem.objects.count(), 1)
        receipt = {"confirmation": self.send(path)["confirmation"]}
        self.assertEqual(self.race((self.owner, "post", path + "publish/", receipt),
                                   (self.owner, "post", path + "withdraw/", receipt)), [200, 409])
        item = KnowledgeItem.objects.get()
        self.assertNotEqual(bool(item.published_id), item.deleted)

    def test_same_id_two_devices_only_bill_once(self):
        self.configure()
        request = self.owner, "post", "runs/", self.confirm()
        self.assertEqual(self.race(request, request), [200, 201])
        self.assertEqual(SkillRun.objects.count(), 1)
        self.assertEqual(self.transport.call_count, 1)
        self.assertEqual(SkillRun.objects.get().call.cost_nanos, 300000)

    def test_same_account_two_devices_race_to_rate(self):
        self.add("拍摄用词")
        run = self.send("runs/", {"skill": "copywriting", "input": "帆布包", "task": "product_title",
                                  "request_id": "two-devices", "mode": "prompt"}, 201)
        path = f"runs/{run['id']}/assessment/"
        self.assertEqual(self.race((self.owner, "put", path, {"hit": True, "version": 0}),
                                   (self.owner, "put", path, {"hit": False, "version": 0})), [200, 409])
        self.assertEqual(SkillRun.objects.get().assessment.version, 1)
        self.assertEqual(self.send("pilot/")["results"][0]["prompt"]["reviewed"], 1)
        self.transport.assert_not_called()

    def test_revoke_while_provider_is_running(self):
        self.configure()
        self.grant("use")
        self.as_user(self.person)
        data = self.confirm()
        self.as_user(self.owner)
        started, resume = Event(), Event()

        def pause(*args):
            started.set()
            if not resume.wait(timeout=15):
                raise AssertionError("revocation failed to finish during provider I/O")
            return 200, test_chat.completed()

        self.transport.side_effect = pause
        with ThreadPoolExecutor(max_workers=1) as pool:
            worker = pool.submit(self.request, self.person, "post", "runs/", data)
            try:
                self.assertTrue(started.wait(timeout=15))
                self.grant("none")
            finally:
                resume.set()
            status, body = worker.result(timeout=30)
        self.assertEqual(status, 404)
        self.assertNotIn("Beg santai", str(body))
        call = SkillRun.objects.get().call
        self.assertIsNone(call.answer)
        self.assertEqual(call.cost_nanos, 300000)
