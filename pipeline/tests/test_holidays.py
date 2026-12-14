import json
from datetime import date

from nycparking import holidays


def test_major_legal_holidays():
    majors = {d for d, (_, major) in holidays.HOLIDAYS.items() if major}
    assert date(2025, 12, 25) in majors
    assert date(2026, 5, 25) in majors  # Memorial Day
    assert date(2026, 7, 3) in majors  # Independence Day, observed
    assert holidays.meters_suspended(date(2025, 11, 27))  # Thanksgiving
    # Six major legal holidays a year (plus an observed day when July 4th is a Saturday).
    for year, n in ((2015, 7), (2025, 6), (2026, 7)):
        assert sum(d.year == year for d in majors) == n
    # Observed days: Christmas 2022 (a Sunday) on Monday the 26th; New Year's Day 2022
    # (a Saturday) on Friday 2021-12-31.
    assert holidays.meters_suspended(date(2022, 12, 26))
    assert holidays.meters_suspended(date(2021, 12, 31))
    # Six to nine a year, every year.
    for year in range(2013, 2028):
        assert 6 <= sum(d.year == year for d in majors) <= 9, year


def test_street_cleaning_only_holidays():
    assert holidays.asp_suspended(date(2026, 2, 17))  # Lunar New Year
    assert not holidays.meters_suspended(date(2026, 2, 17))
    assert not holidays.asp_suspended(date(2026, 2, 19))


def test_every_listed_day_is_covered():
    assert all(holidays.covered(d) for d in holidays.HOLIDAYS)
    # Fiscal years 2014 (from July 2013) to 2027 (to June 2027).
    assert holidays.covered(date(2013, 7, 1)) and holidays.covered(date(2027, 6, 30))
    assert not holidays.covered(date(2012, 12, 31))
    assert not holidays.covered(date(2028, 1, 1))


def test_every_year_has_its_regular_holidays():
    # Holidays DOT has listed every year since 2013 (when they fall on any day).
    for year in range(2013, 2028):
        names = " ".join(n for d, (n, _) in holidays.HOLIDAYS.items() if d.year == year)
        for name in ("Thanksgiving", "Rosh Hashanah", "Eid al-Fitr", "Lunar New Year"):
            assert name in names, (year, name)


def test_days_on_the_same_date_are_merged():
    name, major = holidays.HOLIDAYS[date(2020, 5, 25)]
    assert name == "Eid al-Fitr; Memorial Day" and major


def test_days_between():
    assert holidays.days_between(date(2025, 12, 1), date(2025, 12, 31)) == [
        date(2025, 12, 8),
        date(2025, 12, 25),
    ]


def test_web_file():
    days = json.loads(holidays.web_json())
    assert days["2026-12-25"] == {"name": "Christmas Day", "meters": True}
    assert days["2026-12-08"]["meters"] is False
    assert min(days) >= "2026-01-01" and list(days) == sorted(days)


def test_committed_web_file_is_current():
    # Rerun `python -m nycparking.holidays` after editing the list.
    assert holidays.WEB_FILE.read_text(encoding="utf-8") == holidays.web_json()
