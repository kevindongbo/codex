from decimal import Decimal
from datetime import timedelta
from dataclasses import replace
from pathlib import Path
import shutil
import subprocess
import sys
from unittest.mock import patch

from django.contrib.auth import get_user_model
from django.test import TestCase
from django.utils import timezone
from rest_framework.test import APIClient

from apps.erp.models import AuditLog, ExchangeRateSnapshot, Membership, Organization, ProfitCalculationStrategy, ProfitCalculationWorkingConfig
from apps.erp.exchange_rates import refresh_snapshot
from apps.erp.profit_calculator import CATEGORY_RULES, calculate_profit, category_tree
from apps.erp.profit_shipping_rates import malaysia_cross_border_shipping


ECB_FIXTURE = b'''<?xml version="1.0" encoding="UTF-8"?>
<gesmes:Envelope xmlns:gesmes="http://www.gesmes.org/xml/2002-08-01"
 xmlns="http://www.ecb.int/vocabulary/2002-08-01/eurofxref">
  <Cube><Cube time="2026-07-29">
    <Cube currency="USD" rate="1.1600"/>
    <Cube currency="CNY" rate="8.4000"/>
    <Cube currency="MYR" rate="5.0000"/>
  </Cube></Cube>
</gesmes:Envelope>'''


class FakeRateResponse:
    def __enter__(self):
        return self

    def __exit__(self, exc_type, exc, traceback):
        return False

    def read(self):
        return ECB_FIXTURE.replace(b"2026-07-29", str(timezone.localdate()).encode("ascii"))


class FakePayloadResponse:
    def __init__(self, payload):
        self.payload = payload

    def __enter__(self):
        return self

    def __exit__(self, exc_type, exc, traceback):
        return False

    def read(self):
        return self.payload


ECB_FIXTURE = b'''<?xml version="1.0" encoding="UTF-8"?>
<gesmes:Envelope xmlns:gesmes="http://www.gesmes.org/xml/2002-08-01"
 xmlns="http://www.ecb.int/vocabulary/2002-08-01/eurofxref">
  <Cube><Cube time="2026-07-29">
    <Cube currency="USD" rate="1.1600"/>
    <Cube currency="CNY" rate="8.4000"/>
    <Cube currency="MYR" rate="5.0000"/>
  </Cube></Cube>
</gesmes:Envelope>'''


class FakeRateResponse:
    def __enter__(self):
        return self

    def __exit__(self, exc_type, exc, traceback):
        return False

    def read(self):
        return ECB_FIXTURE.replace(b"2026-07-29", str(timezone.localdate()).encode("ascii"))


class ProfitCalculatorTests(TestCase):
    def base_payload(self, **overrides):
        payload = {
            "country": "MY",
            "seller_type": "cross_border",
            "shop_identity": "marketplace",
            "bxp": False,
            "delivered": True,
            "commission_adjustment": Decimal("1.00"),
            "cny_per_myr": Decimal("1.68"),
            "usd_per_myr": Decimal("0.235"),
            "items": [{
                "sku_name": "帆布包",
                "category_code": "bag-womens-womens-tote-bags",
                "weight_g": Decimal("200"),
                "item_price": Decimal("79.90"),
                "product_cost_cny": Decimal("18.90"),
                "affiliate_rate": Decimal("15"),
            }],
        }
        payload.update(overrides)
        return payload

    def test_weight_drives_shipping_and_official_fee_bases(self):
        result = calculate_profit(self.base_payload())
        item = result["items"][0]
        self.assertEqual(item["rounded_weight_g"], 200)
        self.assertEqual(item["buyer_shipping_fee"], "0.00")
        self.assertEqual(item["seller_shipping_cost"], "3.00")
        self.assertEqual(item["commission_base"], "79.90")
        self.assertEqual(item["transaction_base"], "79.90")
        self.assertEqual(item["product_tax"], "7.26")
        self.assertEqual(item["affiliate_base"], "72.64")
        self.assertEqual(item["official_commission_rate"], "14.58")
        self.assertEqual(item["commission_rate"], "15.58")
        self.assertEqual(item["fees"]["platform_commission"], "12.45")
        self.assertEqual(item["fees"]["transaction_fee"], "3.02")
        self.assertEqual(item["fees"]["affiliate_commission"], "10.90")
        self.assertEqual(item["fees"]["product_cost"], "11.25")
        self.assertEqual(result["revenue"], "79.90")
        self.assertEqual(result["total_fees"], "37.17")
        self.assertEqual(result["settlement_amount"], "42.73")
        self.assertEqual(result["profit"], "31.48")
        self.assertEqual(result["profit_rate"], "39.40")
        self.assertEqual(result["break_even_cpa_usd"], "7.40")
        self.assertEqual(result["break_even_roi"], "2.54")
        self.assertEqual(result["gross_profit"], "31.48")
        self.assertIsNone(result["net_profit"])
        self.assertFalse(result["has_ad_cost"])
        self.assertEqual(result["amount_summary"]["total_revenue"], "79.90")
        self.assertEqual(result["amount_summary"]["total_fees"], "37.17")
        self.assertEqual(result["amount_summary"]["costs_before_ads"], "48.42")

    def test_weight_rounds_up_to_the_next_ten_gram_tier(self):
        payload = self.base_payload()
        payload["items"][0]["weight_g"] = Decimal("181")
        item = calculate_profit(payload)["items"][0]
        self.assertEqual(item["rounded_weight_g"], 190)
        self.assertEqual(item["seller_shipping_cost"], "2.85")

    def test_uploaded_shipping_price_list_examples(self):
        examples = {
            Decimal("180"): (180, Decimal("2.70")),
            Decimal("190"): (190, Decimal("2.85")),
            Decimal("200"): (200, Decimal("3.00")),
            Decimal("370"): (370, Decimal("5.55")),
        }
        for weight, expected in examples.items():
            with self.subTest(weight=weight):
                self.assertEqual(malaysia_cross_border_shipping(weight), expected)

    def test_shipping_does_not_extrapolate_beyond_price_list_limit(self):
        self.assertEqual(malaysia_cross_border_shipping(Decimal("30000")), (30000, Decimal("450.00")))
        with self.assertRaisesRegex(ValueError, "超过当前运费价表范围"):
            malaysia_cross_border_shipping(Decimal("30001"))

    def test_local_store_does_not_apply_cross_border_lvg_tax(self):
        result = calculate_profit(self.base_payload(seller_type="local"))
        self.assertEqual(result["items"][0]["product_tax"], "0.00")
        self.assertEqual(result["items"][0]["affiliate_base"], "79.90")
        self.assertEqual(result["items"][0]["buyer_shipping_fee"], "0.00")
        self.assertEqual(result["items"][0]["seller_shipping_cost"], "0.00")
        self.assertEqual(result["items"][0]["transaction_base"], "79.90")

    def test_actual_ad_roi_calculates_net_profit_only_when_provided(self):
        payload = self.base_payload()
        payload["items"][0]["ad_cost_type"] = "roi"
        payload["items"][0]["ad_cost_value"] = Decimal("4")
        result = calculate_profit(payload)
        self.assertEqual(result["advertising_cost"], "19.98")
        self.assertEqual(result["gross_profit"], "31.48")
        self.assertEqual(result["net_profit"], "11.50")
        self.assertEqual(result["net_margin"], "14.39")
        self.assertTrue(result["has_ad_cost"])

    def test_actual_cpa_usd_converts_to_myr(self):
        payload = self.base_payload()
        payload["items"][0]["ad_cost_type"] = "cpa_usd"
        payload["items"][0]["ad_cost_value"] = Decimal("5")
        result = calculate_profit(payload)
        self.assertEqual(result["advertising_cost"], "21.28")
        self.assertEqual(result["net_profit"], "10.20")

    def test_global_advertising_rebate_recalculates_roi_and_net_profit(self):
        payload = self.base_payload(advertising_rebate_percent=Decimal("10"))
        payload["items"][0].update({"ad_cost_type": "roi", "ad_cost_value": Decimal("4")})

        result = calculate_profit(payload)
        item = result["items"][0]

        self.assertEqual(result["advertising_cost_before_rebate"], "19.98")
        self.assertEqual(result["advertising_rebate_amount"], "2.00")
        self.assertEqual(result["advertising_cost"], "17.98")
        self.assertEqual(result["true_roi"], "4.44")
        self.assertEqual(result["true_roi_status"], "available")
        self.assertIsNone(result["true_cpa_usd"])
        self.assertEqual(result["net_profit"], "13.50")
        self.assertEqual(item["advertising_rebate_percent"], "10.00")
        self.assertEqual(item["advertising_rebate_source"], "global")
        self.assertEqual(item["original_roi"], "4")
        self.assertEqual(item["true_roi"], "4.44")
        self.assertEqual(item["gross_profit"], "31.48")
        self.assertEqual(item["net_profit"], "13.50")

    def test_sku_zero_rebate_override_does_not_inherit_global_rebate(self):
        payload = self.base_payload(advertising_rebate_percent=Decimal("25"))
        payload["items"][0].update({
            "ad_cost_type": "roi",
            "ad_cost_value": Decimal("4"),
            "advertising_rebate_percent_override": Decimal("0"),
        })

        item = calculate_profit(payload)["items"][0]

        self.assertEqual(item["advertising_rebate_percent"], "0.00")
        self.assertEqual(item["advertising_rebate_source"], "sku_override")
        self.assertEqual(item["advertising_rebate_amount"], "0.00")
        self.assertEqual(item["advertising_cost"], "19.98")

    def test_null_sku_rebate_inherits_global_and_cpa_returns_true_cpa(self):
        payload = self.base_payload(advertising_rebate_percent=Decimal("10"))
        payload["items"][0].update({
            "ad_cost_type": "cpa_usd",
            "ad_cost_value": Decimal("5"),
            "advertising_rebate_percent_override": None,
        })

        result = calculate_profit(payload)
        item = result["items"][0]

        self.assertEqual(item["advertising_cost_before_rebate"], "21.28")
        self.assertEqual(item["advertising_rebate_amount"], "2.13")
        self.assertEqual(item["advertising_cost"], "19.15")
        self.assertEqual(item["original_cpa_usd"], "5")
        self.assertEqual(item["true_cpa_usd"], "4.50")
        self.assertEqual(item["true_roi"], "4.17")
        self.assertEqual(result["true_cpa_usd"], "4.50")

    def test_full_rebate_is_free_advertising_without_division_by_zero(self):
        payload = self.base_payload(advertising_rebate_percent=Decimal("100"))
        payload["items"][0].update({"ad_cost_type": "roi", "ad_cost_value": Decimal("4")})

        result = calculate_profit(payload)

        self.assertTrue(result["has_ad_cost"])
        self.assertEqual(result["advertising_cost_before_rebate"], "19.98")
        self.assertEqual(result["advertising_rebate_amount"], "19.98")
        self.assertEqual(result["advertising_cost"], "0.00")
        self.assertEqual(result["true_roi"], "Infinity")
        self.assertEqual(result["true_roi_status"], "infinite")
        self.assertEqual(result["net_profit"], result["gross_profit"])

    def test_multi_sku_ad_totals_equal_sum_of_rounded_sku_amounts(self):
        payload = self.base_payload(advertising_rebate_percent=Decimal("12.50"))
        payload["items"][0].update({"ad_cost_type": "ratio", "ad_cost_value": Decimal("17.35")})
        payload["items"].append(dict(
            payload["items"][0],
            sku_name="第二件",
            item_price=Decimal("43.27"),
            advertising_rebate_percent_override=Decimal("0"),
        ))

        result = calculate_profit(payload)

        for field in (
            "advertising_cost_before_rebate", "advertising_rebate_amount", "advertising_cost"
        ):
            self.assertEqual(
                Decimal(result[field]),
                sum((Decimal(item[field]) for item in result["items"]), Decimal("0")),
            )
        self.assertEqual(
            Decimal(result["gross_profit"]),
            sum((Decimal(item["gross_profit"]) for item in result["items"]), Decimal("0")),
        )
        self.assertEqual(
            Decimal(result["net_profit"]),
            sum((Decimal(item["net_profit"]) for item in result["items"]), Decimal("0")),
        )

    def test_lvg_threshold_uses_original_single_item_price(self):
        payload = self.base_payload()
        payload["items"][0]["item_price"] = Decimal("500.00")
        self.assertEqual(calculate_profit(payload)["items"][0]["product_tax"], "45.45")
        payload["items"][0]["item_price"] = Decimal("550.01")
        self.assertEqual(calculate_profit(payload)["items"][0]["product_tax"], "0.00")

    def test_platform_support_fee_is_charged_once_per_delivered_order_and_allocated(self):
        payload = self.base_payload()
        payload["items"].append(dict(payload["items"][0], sku_name="第二件"))
        result = calculate_profit(payload)
        support = next(row for row in result["breakdown"] if row["key"] == "platform_support_fee")
        self.assertEqual(support["amount"], "0.54")
        self.assertEqual(
            [item["fees"]["platform_support_fee"] for item in result["items"]],
            ["0.27", "0.27"],
        )

    def test_essential_category_waives_platform_support_fee(self):
        payload = self.base_payload()
        payload["items"][0]["category_code"] = (
            "fmcg-food-and-beverages-staples-and-cooking-essentials"
        )
        result = calculate_profit(payload)
        support = next(row for row in result["breakdown"] if row["key"] == "platform_support_fee")
        self.assertEqual(support["amount"], "0.00")

    def test_bxp_fee_is_capped_at_rm54_per_item(self):
        payload = self.base_payload(bxp=True)
        payload["items"][0]["item_price"] = Decimal("2000")
        result = calculate_profit(payload)
        self.assertEqual(result["items"][0]["fees"]["bxp_fee"], "54.00")

    def test_terminal_beauty_category_inherits_official_group_rate(self):
        payload = self.base_payload()
        payload["items"][0]["category_code"] = "beauty-skincare-cleanser"
        item = calculate_profit(payload)["items"][0]
        self.assertEqual(item["category"], "美妆个护 / 护肤 / 洁面")
        self.assertEqual(item["official_commission_rate"], "15.12")
        self.assertEqual(item["commission_rate"], "16.12")

    def test_muslim_fashion_rates_including_all_leaves_and_fee_groups(self):
        from apps.erp.profit_category_taxonomy import iter_taxonomy_leaves

        groups = set()
        for root, group, code, label, parent in iter_taxonomy_leaves():
            if root != "穆斯林时尚":
                continue
            groups.add(parent)
            rule = CATEGORY_RULES[code]
            self.assertEqual(rule.label, " / ".join((root, group, label)))
            self.assertEqual(rule.commission_effective_date, "2026-10-31")
            for shop, bxp, expected in (
                ("marketplace", True, "12.74"), ("marketplace", False, "14.91"),
                ("mall", True, "15.98"), ("mall", False, "18.15"),
            ):
                with self.subTest(code=code, shop=shop, bxp=bxp):
                    self.assertEqual(rule.rate(shop, bxp), Decimal(expected))
                    self.assertEqual(CATEGORY_RULES[parent].rate(shop, bxp), Decimal(expected))
        self.assertEqual(groups, {k for k in CATEGORY_RULES if k.startswith("fashion-muslim-fashion-")})
        self.assertEqual(len(groups), 9)

    def test_muslim_fashion_mixed_order_and_manual_commission(self):
        payload = self.base_payload(shop_identity="mall", commission_adjustment=Decimal("0"))
        bag = payload["items"][0]
        payload["items"].extend([
            dict(bag, category_code="muslim-accessories-sampin-belt", manual_commission_rate=Decimal("0")),
            dict(bag, category_code="muslim-men-baju-melayu", ad_cost_type="roi", ad_cost_value=Decimal("4")),
        ])
        result = calculate_profit(payload)
        old, belt, set_item = result["items"]
        self.assertEqual(old["official_commission_rate"], "17.82")
        self.assertEqual(belt["category"], "穆斯林时尚 / 服饰配件 / Sampin 腰带")
        self.assertEqual(belt["fees"]["platform_commission"], "0.00")
        self.assertEqual(set_item["official_commission_rate"], "18.15")
        self.assertEqual(set_item["fees"]["platform_commission"], "14.50")
        self.assertEqual(set_item["seller_shipping_cost"], "3.00")
        self.assertEqual(set_item["product_tax"], "7.26")
        self.assertIsNotNone(result["net_profit"])
        del payload["items"][1]["manual_commission_rate"]
        self.assertEqual(calculate_profit(payload)["items"][1]["commission_rate"], "18.15")

    def test_manual_commission_overrides_only_its_sku_and_clearing_restores_auto(self):
        payload = self.base_payload()
        payload["items"].append(dict(payload["items"][0], sku_name="第二件"))
        payload["items"][0]["manual_commission_rate"] = Decimal("10")
        result = calculate_profit(payload)
        self.assertEqual(result["items"][0]["commission_rate"], "10")
        self.assertEqual(result["items"][0]["commission_rate_source"], "manual")
        self.assertEqual(result["items"][1]["commission_rate"], "15.58")
        self.assertEqual(result["items"][1]["commission_rate_source"], "official_adjusted")
        del payload["items"][0]["manual_commission_rate"]
        self.assertEqual(calculate_profit(payload)["items"][0]["commission_rate"], "15.58")

    def test_zero_adjustment_restores_official_rate(self):
        result = calculate_profit(self.base_payload(commission_adjustment=Decimal("0")))
        self.assertEqual(result["items"][0]["commission_rate"], "14.58")

    @patch("apps.erp.profit_calculator.resolve_category")
    def test_missing_official_commission_requires_a_manual_rate(self, mocked_resolve_category):
        original = CATEGORY_RULES["bag-womens-womens-tote-bags"]
        mocked_resolve_category.return_value = replace(
            original,
            marketplace_bxp=None,
            marketplace_standard=None,
            mall_bxp=None,
            mall_standard=None,
        )
        with self.assertRaisesRegex(ValueError, "没有官方佣金率"):
            calculate_profit(self.base_payload())
        payload = self.base_payload()
        payload["items"][0]["manual_commission_rate"] = Decimal("10")
        self.assertEqual(calculate_profit(payload)["items"][0]["commission_rate"], "10")

    def test_buyer_shipping_is_order_level_and_only_changes_transaction_fee_base(self):
        payload = self.base_payload()
        payload["buyer_pays_shipping"] = True
        payload["buyer_shipping_region"] = "west_malaysia"
        result = calculate_profit(payload)
        item = result["items"][0]
        self.assertEqual(result["revenue"], "79.90")
        self.assertEqual(item["transaction_base"], "82.80")
        self.assertEqual(result["transaction_fee"]["amount"], "3.13")
        self.assertEqual(result["shipping"]["buyer_shipping_amount"], "2.90")
        buyer_shipping = next(row for row in result["breakdown"] if row["key"] == "buyer_shipping_fee")
        self.assertTrue(buyer_shipping["exclude_from_group_total"])

    def test_buyer_shipping_is_reference_only_and_follows_logistics_sorting(self):
        payload = self.base_payload()
        payload["buyer_pays_shipping"] = True
        result = calculate_profit(payload)
        logistics = next(group for group in result["breakdown_groups"] if group["key"] == "物流")
        self.assertEqual(logistics["amount"], "3.00")
        self.assertEqual([row["key"] for row in logistics["items"]], ["seller_shipping_cost", "buyer_shipping_fee"])
        self.assertEqual(result["revenue"], "79.90")

    def test_customer_refund_reduces_transaction_fee_base_without_reducing_revenue(self):
        result = calculate_profit(self.base_payload(customer_refund=Decimal("10.00")))
        transaction = next(row for row in result["breakdown"] if row["key"] == "transaction_fee")
        self.assertEqual(result["revenue"], "79.90")
        self.assertEqual(result["customer_refund"], "10.00")
        self.assertEqual(transaction["amount"], "2.64")

    def test_east_malaysia_buyer_shipping_is_charged_once_for_multiple_skus(self):
        payload = self.base_payload(buyer_pays_shipping=True, buyer_shipping_region="east_malaysia")
        payload["items"].append(dict(payload["items"][0], sku_name="第二件"))
        result = calculate_profit(payload)
        self.assertEqual(result["shipping"]["buyer_shipping_amount"], "8.00")
        self.assertEqual(result["transaction_fee"]["base"], "167.80")
        self.assertEqual([item["buyer_shipping_fee"] for item in result["items"]], ["8.00", "0.00"])
        logistics = next(group for group in result["breakdown_groups"] if group["key"] == "物流")
        self.assertEqual(logistics["amount"], "6.00")

    def test_transaction_fee_adjustment_is_percentage_points_and_never_negative(self):
        result = calculate_profit(self.base_payload(transaction_fee_adjustment=Decimal("1.22")))
        self.assertEqual(result["transaction_fee"]["official_rate"], "3.78")
        self.assertEqual(result["transaction_fee"]["applied_rate"], "5.00")
        self.assertEqual(result["transaction_fee"]["amount"], "4.00")
        zero = calculate_profit(self.base_payload(transaction_fee_adjustment=Decimal("-9")))
        self.assertEqual(zero["transaction_fee"]["applied_rate"], "0.00")
        self.assertEqual(zero["transaction_fee"]["amount"], "0.00")

    def test_unrelated_actual_settlement_values_never_override_estimate(self):
        expected = calculate_profit(self.base_payload())
        payload = self.base_payload()
        payload.update({
            "actual_platform_commission": Decimal("0"),
            "actual_transaction_fee": Decimal("0"),
            "actual_bxp_fee": Decimal("0"),
            "actual_affiliate_commission": Decimal("0"),
            "actual_seller_shipping_cost": Decimal("0"),
            "actual_platform_support_fee": Decimal("0"),
        })
        self.assertEqual(calculate_profit(payload), expected)

    def test_breakdown_keeps_sales_first_and_sorts_groups_by_share(self):
        groups = calculate_profit(self.base_payload())["breakdown_groups"]
        self.assertEqual(groups[0]["key"], "收入")
        shares = [Decimal(group["share"]) for group in groups[1:] if Decimal(group["amount"]) > 0]
        self.assertEqual(shares, sorted(shares, reverse=True))
        logistics = next(group for group in groups if group["key"] == "物流")
        self.assertEqual([row["key"] for row in logistics["items"]], ["seller_shipping_cost", "buyer_shipping_fee"])

    def test_operator_tree_contains_all_three_roots(self):
        tree = category_tree()
        self.assertEqual([node["label"] for node in tree], ["箱包", "美妆个护", "穆斯林时尚"])
        bags, beauty, muslim = tree
        self.assertEqual(len(muslim["children"]), 9)
        codes = [leaf["code"] for root in tree for group in root["children"] for leaf in group["children"]]
        self.assertEqual(len(codes), len(set(codes)))
        self.assertTrue(set(codes).issubset(CATEGORY_RULES))
        self.assertEqual(
            [node["label"] for node in bags["children"]],
            ["女包", "男包", "旅行箱包", "功能箱包", "箱包配件"],
        )
        self.assertEqual(len(beauty["children"]), 16)
        self.assertGreaterEqual(sum(len(node["children"]) for node in bags["children"]), 60)
        self.assertGreaterEqual(sum(len(node["children"]) for node in beauty["children"]), 120)


class ProfitCalculatorFrontendModuleTests(TestCase):
    def test_rebate_override_and_revision_helpers_execute_in_node(self):
        node = shutil.which("node")
        if not node:
            bundled_node = (
                Path(sys.executable).resolve().parent.parent / "node" / "bin" /
                ("node.exe" if sys.platform == "win32" else "node")
            )
            if bundled_node.exists():
                node = str(bundled_node)
        if not node:
            self.skipTest("Node.js is not available in this backend test environment")
        repository = Path(__file__).resolve().parents[4]
        script = """
const assert = require('node:assert/strict');
require('./profit-calculator.js');
const hooks = globalThis.DongboProfitCalculatorTestHooks;
assert.equal(hooks.nullablePercent(''), null);
assert.equal(hooks.nullablePercent(null), null);
assert.equal(hooks.nullablePercent('0'), '0.00');
assert.equal(hooks.nullablePercent('12.345'), '12.35');
assert.deepEqual(hooks.advertisingRebateConfig(''), {advertising_rebate_percent: '0.00'});
assert.deepEqual(hooks.advertisingRebateConfig('15'), {advertising_rebate_percent: '15.00'});
assert.equal(hooks.revisionFrom({revision: 3}), 3);
assert.equal(hooks.revisionFrom({revision: 3, current_revision: 4}), 4);
assert.equal(hooks.revisionFrom({server_revision: 5}), 5);
assert.deepEqual(
  hooks.buildWorkingConfigPayload({advertising_rebate_percent: '10.00'}, 'auto', '1.68', '0.235', 6),
  {config: {advertising_rebate_percent: '10.00'}, rate_mode: 'auto', manual_cny_per_myr: null, manual_usd_per_myr: null, revision: 6}
);
assert.deepEqual(
  hooks.buildWorkingConfigPayload({advertising_rebate_percent: '0.00'}, 'manual', '1.68', '0.235', 7),
  {config: {advertising_rebate_percent: '0.00'}, rate_mode: 'manual', manual_cny_per_myr: '1.68', manual_usd_per_myr: '0.235', revision: 7}
);
assert.deepEqual(hooks.workingConfigFailure({status: 500}), {retry_mode: 'save', current_revision: null});
assert.deepEqual(hooks.workingConfigFailure({status: 409, data: {current_revision: 9}}), {retry_mode: 'conflict', current_revision: 9});
assert.deepEqual(hooks.strategyActivationPayload(9), {working_revision: 9});
"""
        completed = subprocess.run(
            [node, "-e", script],
            cwd=repository,
            capture_output=True,
            text=True,
            check=False,
        )
        self.assertEqual(completed.returncode, 0, completed.stderr or completed.stdout)


class ProfitCalculatorApiTests(TestCase):
    def test_activating_deleted_strategy_returns_404_without_changing_defaults(self):
        response = self.client.post('/api/profit-calculator/strategies/00000000-0000-0000-0000-000000000001/activate/', {'working_revision': 0}, format='json')
        self.assertEqual(response.status_code, 404)
        self.assertFalse(ProfitCalculationWorkingConfig.objects.filter(organization=self.organization).exists())

    def setUp(self):
        self.user = get_user_model().objects.create_user(username="calculator", password="test-pass-123")
        self.organization = Organization.objects.create(name="东铂", slug="profit-calculator")
        Membership.objects.create(organization=self.organization, user=self.user, role=Membership.Role.ADMIN)
        self.client = APIClient()
        self.client.force_authenticate(self.user)

    def test_config_returns_auditable_three_level_rules(self):
        response = self.client.get("/api/profit-calculator/config/")
        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.data["transaction_rate"], "3.78")
        self.assertEqual(response.data["platform_support_fee"], "0.54")
        self.assertEqual(response.data["lvg_rate"], "10.00")
        self.assertEqual(response.data["default_commission_adjustment"], "1.00")
        self.assertEqual(response.data["shipping_rate_version"], "MY-CB-2026-05-15")
        self.assertEqual(response.data["shipping_source_file"], "东南亚跨境物流运费价格表20260515(1).xlsx")
        self.assertEqual(response.data["shipping_max_weight_g"], "30000")
        self.assertGreater(len(response.data["categories"]), 240)
        self.assertEqual(
            [node["label"] for node in response.data["category_tree"]],
            ["箱包", "美妆个护", "穆斯林时尚"],
        )
        self.assertEqual(len(response.data["categories"][0]["path"]), 3)
        self.assertTrue(response.data["sources"]["lvg_tax"].startswith("https://mysst.customs.gov.my/"))

    def test_working_config_is_shared_and_keeps_manual_rates_outside_named_strategy(self):
        config = {
            "country": "MY", "seller_type": "local", "shop_identity": "marketplace", "bxp": True,
            "commission_adjustment": "2.00", "buyer_pays_shipping": False,
            "buyer_shipping_region": "west_malaysia", "transaction_fee_adjustment": "1.00", "display_currency": "CNY",
        }
        initial = self.client.get("/api/profit-calculator/working-config/")
        self.assertEqual(initial.status_code, 200, initial.data)
        self.assertEqual(initial.data["revision"], 0)
        saved = self.client.put("/api/profit-calculator/working-config/", {
            "config": config, "rate_mode": "manual", "manual_cny_per_myr": "1.680000", "manual_usd_per_myr": "0.235000",
            "revision": initial.data["revision"],
        }, format="json")
        self.assertEqual(saved.status_code, 200, saved.data)
        self.assertEqual(saved.data["config"]["seller_type"], "local")
        self.assertEqual(saved.data["rate_mode"], "manual")
        self.assertEqual(saved.data["revision"], 1)
        refreshed = self.client.get("/api/profit-calculator/working-config/")
        self.assertEqual(refreshed.status_code, 200, refreshed.data)
        self.assertEqual(refreshed.data["manual_cny_per_myr"], "1.680000")
        self.assertEqual(ProfitCalculationWorkingConfig.objects.filter(organization=self.organization).count(), 1)
        strategy = self.client.post("/api/profit-calculator/strategies/", {"name": "Named", "config": {**config, "seller_type": "cross_border"}}, format="json")
        self.assertEqual(strategy.status_code, 201, strategy.data)
        refreshed_again = self.client.get("/api/profit-calculator/working-config/")
        self.assertEqual(refreshed_again.data["config"]["seller_type"], "local")
        self.assertTrue(AuditLog.objects.filter(action="profit_calculator.working_config.save").exists())

    def test_strategy_create_and_update_atomically_promote_the_default(self):
        config = {
            "country": "MY", "seller_type": "cross_border", "shop_identity": "marketplace", "bxp": False,
            "commission_adjustment": "1.00", "buyer_pays_shipping": True, "buyer_shipping_region": "west_malaysia",
            "transaction_fee_adjustment": "0.00", "display_currency": "MYR",
        }
        first = self.client.post("/api/profit-calculator/strategies/", {"name": "默认西马", "config": config}, format="json")
        self.assertEqual(first.status_code, 201, first.data)
        second = self.client.post("/api/profit-calculator/strategies/", {"name": "东马策略", "config": {**config, "buyer_shipping_region": "east_malaysia"}}, format="json")
        self.assertEqual(second.status_code, 201, second.data)
        self.assertEqual(ProfitCalculationStrategy.objects.filter(organization=self.organization, is_default=True).count(), 1)
        self.assertEqual(ProfitCalculationStrategy.objects.get(is_default=True).name, "东马策略")
        update = self.client.patch("/api/profit-calculator/strategies/%s/" % first.data["id"], {"name": "西马已覆盖", "config": config}, format="json")
        self.assertEqual(update.status_code, 200, update.data)
        self.assertEqual(ProfitCalculationStrategy.objects.get(is_default=True).name, "西马已覆盖")
        self.assertTrue(AuditLog.objects.filter(organization=self.organization, action="profit_strategy.update").exists())

    def test_same_name_create_overwrites_inside_a_transaction_and_becomes_default(self):
        config = {"country": "MY", "seller_type": "cross_border", "shop_identity": "marketplace", "bxp": False, "commission_adjustment": "1", "buyer_pays_shipping": False, "buyer_shipping_region": "west_malaysia", "transaction_fee_adjustment": "0", "display_currency": "MYR"}
        first = self.client.post("/api/profit-calculator/strategies/", {"name": "唯一名称", "config": config}, format="json")
        self.assertEqual(first.status_code, 201, first.data)
        second = self.client.post("/api/profit-calculator/strategies/", {"name": "唯一名称", "config": {**config, "transaction_fee_adjustment": "2.00"}}, format="json")
        self.assertEqual(second.status_code, 200, second.data)
        self.assertEqual(second.data["id"], first.data["id"])
        self.assertEqual(ProfitCalculationStrategy.objects.filter(organization=self.organization).count(), 1)
        self.assertEqual(second.data["config"]["transaction_fee_adjustment"], "2.00")
        self.assertTrue(second.data["is_default"])
        self.assertTrue(AuditLog.objects.filter(organization=self.organization, action="profit_strategy.overwrite").exists())

    def test_strategy_activate_and_delete_keep_one_default_then_allow_empty_list(self):
        config = {"country": "MY", "seller_type": "cross_border", "shop_identity": "marketplace", "bxp": False, "commission_adjustment": "1", "buyer_pays_shipping": True, "buyer_shipping_region": "west_malaysia", "transaction_fee_adjustment": "0", "display_currency": "MYR"}
        first = self.client.post("/api/profit-calculator/strategies/", {"name": "A 西马", "config": config}, format="json")
        second = self.client.post("/api/profit-calculator/strategies/", {"name": "B 东马", "config": {**config, "buyer_shipping_region": "east_malaysia"}}, format="json")
        activated = self.client.post(
            "/api/profit-calculator/strategies/%s/activate/" % first.data["id"],
            {"working_revision": 0}, format="json",
        )
        self.assertEqual(activated.status_code, 200, activated.data)
        self.assertEqual(activated.data["working_revision"], 1)
        self.assertEqual(ProfitCalculationStrategy.objects.filter(organization=self.organization, is_default=True).count(), 1)
        self.assertEqual(str(ProfitCalculationStrategy.objects.get(organization=self.organization, is_default=True).pk), str(first.data["id"]))
        self.assertTrue(AuditLog.objects.filter(organization=self.organization, action="profit_strategy.activate").exists())
        deleted = self.client.delete("/api/profit-calculator/strategies/%s/" % first.data["id"])
        self.assertEqual(deleted.status_code, 204)
        self.assertEqual(str(ProfitCalculationStrategy.objects.get(organization=self.organization, is_default=True).pk), str(second.data["id"]))
        self.assertEqual(self.client.delete("/api/profit-calculator/strategies/%s/" % second.data["id"]).status_code, 204)
        self.assertFalse(ProfitCalculationStrategy.objects.filter(organization=self.organization).exists())
        self.assertTrue(AuditLog.objects.filter(organization=self.organization, action="profit_strategy.delete").exists())

    def test_working_config_and_strategy_activation_reject_stale_revisions(self):
        initial = self.client.get("/api/profit-calculator/working-config/")
        config = {
            "country": "MY", "seller_type": "cross_border", "shop_identity": "marketplace",
            "bxp": False, "commission_adjustment": "1.00", "buyer_pays_shipping": False,
            "buyer_shipping_region": "west_malaysia", "transaction_fee_adjustment": "0.00",
            "advertising_rebate_percent": "10.00", "display_currency": "MYR",
        }
        saved = self.client.put(
            "/api/profit-calculator/working-config/",
            {"config": config, "rate_mode": "auto", "revision": initial.data["revision"]},
            format="json",
        )
        self.assertEqual(saved.status_code, 200, saved.data)

        stale = self.client.put(
            "/api/profit-calculator/working-config/",
            {"config": {**config, "advertising_rebate_percent": "20.00"}, "revision": 0},
            format="json",
        )
        self.assertEqual(stale.status_code, 409, stale.data)
        self.assertEqual(int(stale.data["current_revision"]), 1)
        refreshed = self.client.get("/api/profit-calculator/working-config/")
        self.assertEqual(refreshed.data["config"]["advertising_rebate_percent"], "10.00")

        strategy = self.client.post(
            "/api/profit-calculator/strategies/", {"name": "并发策略", "config": config}, format="json"
        )
        self.assertEqual(strategy.status_code, 201, strategy.data)
        activation = self.client.post(
            "/api/profit-calculator/strategies/%s/activate/" % strategy.data["id"],
            {"working_revision": 0}, format="json",
        )
        self.assertEqual(activation.status_code, 409, activation.data)
        self.assertEqual(int(activation.data["current_revision"]), 1)

    def test_strategy_writes_are_organization_scoped_and_disabled_shipping_uses_west_malaysia(self):
        config = {"country": "MY", "seller_type": "cross_border", "shop_identity": "marketplace", "bxp": False, "commission_adjustment": "1", "buyer_pays_shipping": False, "buyer_shipping_region": "east_malaysia", "transaction_fee_adjustment": "0", "display_currency": "MYR"}
        created = self.client.post("/api/profit-calculator/strategies/", {"name": "本组织策略", "config": config}, format="json")
        self.assertEqual(created.status_code, 201, created.data)
        self.assertEqual(created.data["config"]["buyer_shipping_region"], "west_malaysia")
        other_user = get_user_model().objects.create_user(username="other-calculator", password="test-pass-123")
        other_organization = Organization.objects.create(name="其他组织", slug="other-profit-calculator")
        Membership.objects.create(organization=other_organization, user=other_user, role=Membership.Role.ADMIN, permissions=["profit_rules"])
        other_client = APIClient()
        other_client.force_authenticate(other_user)
        path = "/api/profit-calculator/strategies/%s/" % created.data["id"]
        # The role permission guard may reject before lookup (403); either way a
        # different organization cannot read or mutate this strategy.
        self.assertEqual(other_client.get(path).status_code, 403)
        self.assertEqual(other_client.post(path + "activate/", format="json").status_code, 403)
        self.assertEqual(other_client.patch(path, {"name": "越权", "config": config}, format="json").status_code, 403)
        self.assertEqual(other_client.delete(path).status_code, 403)

    def test_muslim_fashion_selection_reaches_calculator_and_honours_shared_adjustment(self):
        config = self.client.get("/api/profit-calculator/config/").data
        root = next(r for r in config["category_tree"] if r["label"] == "穆斯林时尚")
        group = next(g for g in root["children"] if g["label"] == "男装")
        code = next(c["code"] for c in group["children"] if c["label"] == "Baju Melayu 套装")
        category = next(c for c in config["categories"] if c["code"] == code)
        self.assertEqual(category["rates"]["marketplace_bxp"], "12.74")
        payload = {
            "country": "MY", "seller_type": "local", "shop_identity": "marketplace",
            "bxp": True, "commission_adjustment": "1.10", "cny_per_myr": "1.60592",
            "items": [{"category_code": code, "item_price": "79.90", "weight_g": "200",
                       "product_cost_cny": "18.90", "affiliate_rate": "15.00"}],
        }
        response = self.client.post("/api/profit-calculator/calculate/", payload, format="json")
        self.assertEqual(response.status_code, 200, response.data)
        detail = response.data["items"][0]
        self.assertEqual(detail["category"], "穆斯林时尚 / 男装 / Baju Melayu 套装")
        self.assertEqual(detail["commission_effective_date"], "2026-10-31")
        self.assertEqual(detail["commission_rate"], "13.84")
        self.assertEqual(detail["fees"]["platform_commission"], "11.06")
        self.assertEqual(detail["fees"]["bxp_fee"], "3.88")
        self.assertEqual(detail["seller_shipping_cost"], "0.00")
        self.assertIsNone(response.data["net_profit"])
        self.assertIn("MF-2026-10-31", response.data["rule_version"])
        payload["items"][0]["category_code"] = "muslim-invalid"
        self.assertEqual(self.client.post("/api/profit-calculator/calculate/", payload, format="json").status_code, 400)

    def test_calculate_requires_weight(self):
        response = self.client.post("/api/profit-calculator/calculate/", {
            "country": "MY",
            "seller_type": "cross_border",
            "shop_identity": "marketplace",
            "cny_per_myr": "1.68",
            "items": [{
                "category_code": "bag-womens-womens-tote-bags",
                "item_price": "10.00",
            }],
        }, format="json")
        self.assertEqual(response.status_code, 400)
        self.assertIn("weight_g", response.data["items"][0])

    def test_calculate_validates_rebate_ranges_and_preserves_null_vs_zero(self):
        item = {
            "category_code": "bag-womens-womens-tote-bags",
            "weight_g": "200",
            "item_price": "79.90",
            "ad_cost_type": "roi",
            "ad_cost_value": "4",
            "advertising_rebate_percent_override": None,
        }
        payload = {
            "country": "MY",
            "seller_type": "cross_border",
            "shop_identity": "marketplace",
            "cny_per_myr": "1.68",
            "usd_per_myr": "0.235",
            "advertising_rebate_percent": "10",
            "items": [item],
        }

        inherited = self.client.post(
            "/api/profit-calculator/calculate/", payload, format="json"
        )
        self.assertEqual(inherited.status_code, 200, inherited.data)
        self.assertEqual(inherited.data["items"][0]["advertising_rebate_source"], "global")
        self.assertEqual(inherited.data["items"][0]["advertising_rebate_percent"], "10.00")

        payload["items"][0]["advertising_rebate_percent_override"] = "0"
        overridden = self.client.post(
            "/api/profit-calculator/calculate/", payload, format="json"
        )
        self.assertEqual(overridden.status_code, 200, overridden.data)
        self.assertEqual(overridden.data["items"][0]["advertising_rebate_source"], "sku_override")
        self.assertEqual(overridden.data["items"][0]["advertising_rebate_percent"], "0.00")

        payload["advertising_rebate_percent"] = "100.01"
        rejected = self.client.post(
            "/api/profit-calculator/calculate/", payload, format="json"
        )
        self.assertEqual(rejected.status_code, 400)
        self.assertIn("advertising_rebate_percent", rejected.data)

    def test_calculate_rejects_weight_outside_shipping_price_list(self):
        response = self.client.post("/api/profit-calculator/calculate/", {
            "country": "MY",
            "seller_type": "cross_border",
            "shop_identity": "marketplace",
            "cny_per_myr": "1.68",
            "items": [{
                "category_code": "bag-womens-womens-tote-bags",
                "weight_g": "30001",
                "item_price": "10.00",
            }],
        }, format="json")
        self.assertEqual(response.status_code, 400)
        self.assertIn("超过当前运费价表范围", str(response.data["items"][0]["weight_g"]))

    @patch("apps.erp.exchange_rates.urlopen", return_value=FakeRateResponse())
    def test_exchange_rates_are_derived_from_one_ecb_daily_snapshot(self, mocked_urlopen):
        response = self.client.get("/api/profit-calculator/exchange-rates/?refresh=1")
        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.data["date"], str(timezone.localdate()))
        self.assertEqual(response.data["cny_per_myr"], "1.680000")
        self.assertEqual(response.data["usd_per_myr"], "0.232000")
        self.assertEqual(response.data["source"], "European Central Bank")
        self.assertFalse(response.data["stale"])
        mocked_urlopen.assert_called_once()

    @patch("apps.erp.exchange_rates.urlopen", side_effect=TimeoutError("upstream timeout"))
    def test_exchange_rates_return_last_good_snapshot_when_refresh_fails(self, mocked_urlopen):
        ExchangeRateSnapshot.objects.create(
            organization=self.organization, effective_date="2026-07-28",
            fetched_at=timezone.now(), myr_cny="1.67000000", myr_usd="0.23100000", source="Manual",
            source_url="", validation_status="valid", is_current=True,
        )
        response = self.client.get("/api/profit-calculator/exchange-rates/?refresh=1")
        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.data["date"], "2026-07-28")
        self.assertTrue(response.data["stale"])
        self.assertGreaterEqual(mocked_urlopen.call_count, 3)

    @patch("apps.erp.exchange_rates.urlopen", side_effect=[
        TimeoutError("primary timeout"), TimeoutError("primary timeout"),
        FakePayloadResponse(
            ('{"date":"%s","rates":{"CNY":1.690000,"USD":0.236000}}' % timezone.localdate()).encode("utf-8")
        ),
    ])
    def test_exchange_rates_switch_to_backup_source_and_persist_failure_summary(self, mocked_urlopen):
        ExchangeRateSnapshot.objects.create(
            organization=self.organization, effective_date=timezone.localdate() - timedelta(days=1), fetched_at=timezone.now(),
            myr_cny="1.680000", myr_usd="0.235000", source="European Central Bank",
            source_url="https://www.ecb.europa.eu/stats/eurofxref/eurofxref-daily.xml",
            validation_status="valid", is_current=True,
        )
        response = self.client.get("/api/profit-calculator/exchange-rates/?refresh=1")
        self.assertEqual(response.status_code, 200, response.data)
        self.assertEqual(response.data["source"], "Frankfurter")
        self.assertEqual(len(response.data["failures"]), 2)
        snapshot = ExchangeRateSnapshot.objects.get(pk=response.data["id"])
        self.assertEqual(snapshot.myr_cny, Decimal("1.690000"))
        self.assertEqual(snapshot.myr_usd, Decimal("0.236000"))
        self.assertIn("earlier failures", snapshot.response_summary)
        self.assertEqual(mocked_urlopen.call_count, 3)
        self.assertTrue(AuditLog.objects.filter(
            organization=self.organization, object_id=str(snapshot.pk), action="exchange_rate.source_switch"
        ).exists())

    @patch("apps.erp.exchange_rates.urlopen")
    def test_background_refresh_preserves_manual_current_snapshot(self, mocked_urlopen):
        manual = ExchangeRateSnapshot.objects.create(
            organization=self.organization, effective_date=timezone.localdate(), fetched_at=timezone.now(),
            myr_cny="1.700000", myr_usd="0.240000", source="Manual",
            validation_status="manual", is_current=True,
        )
        snapshot, failures = refresh_snapshot(self.organization, respect_manual=True)
        self.assertEqual(snapshot.pk, manual.pk)
        self.assertEqual(failures, ["manual override preserved"])
        mocked_urlopen.assert_not_called()
