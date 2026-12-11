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


def test_street_cleaning_only_holidays():
    assert holidays.asp_suspended(date(2026, 2, 17))  # Lunar New Year
    assert not holidays.meters_suspended(date(2026, 2, 17))
    assert not holidays.asp_suspended(date(2026, 2, 19))


def test_every_listed_day_is_covered():
    assert all(holidays.covered(d) for d in holidays.HOLIDAYS)
    assert holidays.covered(date(2015, 7, 1)) and holidays.covered(date(2026, 6, 30))
    assert not holidays.covered(date(2020, 3, 1))


def test_days_between():
    assert holidays.days_between(date(2025, 12, 1), date(2025, 12, 31)) == [
        date(2025, 12, 8),
        date(2025, 12, 25),
    ]
