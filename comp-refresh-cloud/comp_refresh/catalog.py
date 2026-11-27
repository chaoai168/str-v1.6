"""Audited Tokinoma & representative workbook competitor catalog (from Price Engine V1.2 read-only audit)."""
from __future__ import annotations

from .models import CompetitorSpec


def tokinoma_competitors() -> list[CompetitorSpec]:
    """Exact Tokinoma competitor rows from Price Engine V1.2 (target_adults=10, RQ_Comp median D10=10).

    Note: comp_rate_base (col D on competitor rows) differs from target_adults (10) on 4 of 5 units!
    Collector ALWAYS searches at target_adults=10 and stores accommodation-only rate in RQ_Comp;
    Calendar applies raw + (10 - comp_rate_base) * extra_guest_fee ONCE.
    """
    return [
        CompetitorSpec(
            group_unit="TOKINOMA",
            shared_units=("TOKINOMA",),
            city="Furano",
            slot=1,
            name="Eclat [5BR / 16 guests]",
            url="https://www.airbnb.com/rooms/1578736845458984149",
            price_identity="1578736845458984149",
            availability_identity="1578736845458984149",
            rq_row=5,
            cal_row=5,
            median_row_rq=10,
            target_adults=10,
            comp_rate_base=13,
            configured_cleaning_jpy=25300,
            extra_guest_fee_jpy=2000,
            min_stay_hint="1",
            primary_source="manual_intake",
        ),
        CompetitorSpec(
            group_unit="TOKINOMA",
            shared_units=("TOKINOMA",),
            city="Furano",
            slot=2,
            name="Snow Garden [5BR / 16 guests]",
            url="https://www.airbnb.com/rooms/1515593646256236815",
            price_identity="1515593646256236815",
            availability_identity="1515593646256236815",
            rq_row=6,
            cal_row=6,
            median_row_rq=10,
            target_adults=10,
            comp_rate_base=14,
            configured_cleaning_jpy=28500,
            extra_guest_fee_jpy=2000,
            min_stay_hint="1",
            primary_source="manual_intake",
        ),
        CompetitorSpec(
            group_unit="TOKINOMA",
            shared_units=("TOKINOMA",),
            city="Furano",
            slot=3,
            name="Violet Garden [5BR / 16 guests]",
            url="https://www.airbnb.com/rooms/1490872956246361161",
            price_identity="1490872956246361161",
            availability_identity="1490872956246361161",
            rq_row=7,
            cal_row=7,
            median_row_rq=10,
            target_adults=10,
            comp_rate_base=14,
            configured_cleaning_jpy=22000,
            extra_guest_fee_jpy=2000,
            min_stay_hint="1",
            primary_source="manual_intake",
        ),
        CompetitorSpec(
            group_unit="TOKINOMA",
            shared_units=("TOKINOMA",),
            city="Furano",
            slot=4,
            name="Shelbourne [5BR / 14 guests]",
            url="https://www.airbnb.com/rooms/1393786075630042142",
            price_identity="1393786075630042142",
            availability_identity="1393786075630042142",
            rq_row=8,
            cal_row=8,
            median_row_rq=10,
            target_adults=10,
            comp_rate_base=11,
            configured_cleaning_jpy=20000,
            extra_guest_fee_jpy=2000,
            min_stay_hint="1",
            primary_source="manual_intake",
        ),
        CompetitorSpec(
            group_unit="TOKINOMA",
            shared_units=("TOKINOMA",),
            city="Furano",
            slot=5,
            name="Liebe [4BR / 16 guests]",
            url="https://www.airbnb.com/rooms/1611986927082495983",
            price_identity="1611986927082495983",
            availability_identity="1611986927082495983",
            rq_row=9,
            cal_row=9,
            median_row_rq=10,
            target_adults=10,
            comp_rate_base=10,
            configured_cleaning_jpy=19500,
            extra_guest_fee_jpy=1000,
            min_stay_hint="1",
            primary_source="manual_intake",
        ),
    ]


def sample_special_competitors() -> list[CompetitorSpec]:
    """Examples of parent/child availability aliases and exact-party Rakuten/Booking hotel exceptions."""
    return [
        CompetitorSpec(
            group_unit="LARC201",
            shared_units=("LARC201", "LARC303"),
            city="Sapporo",
            slot=2,
            name="Nordic [4units / 3-4guests]",
            url="https://www.airbnb.com/rooms/1389816573531106971",
            price_identity="1389816573531106971",       # Parent retained for RQ_Comp guard
            availability_identity="1390399812424972017", # Verified child for Comp_Avail & Heatmap!
            rq_row=100,
            cal_row=108,
            median_row_rq=105,
            target_adults=3,
            comp_rate_base=4,
            configured_cleaning_jpy=8000,
            extra_guest_fee_jpy=0,
            primary_source="manual_intake",
        ),
        CompetitorSpec(
            group_unit="LAVENDER",
            shared_units=("LAVENDER",),
            city="Sapporo",
            slot=6,
            name="Randor Susukino 60㎡ [Suite / 10g]",
            url="https://hotel.travel.rakuten.co.jp/hotelinfo/plan/172766?f_syu=1fff",
            price_identity="rakuten:172766:1fff",
            availability_identity="rakuten:172766:1fff",
            rq_row=23,
            cal_row=24,
            median_row_rq=25,
            target_adults=7,
            is_hotel_exact_party=True,
            primary_source="rakuten_api",
            alternate_sources=("manual_intake",),
        ),
    ]
