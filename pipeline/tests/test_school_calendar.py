from datetime import date, timedelta

from nycparking import holidays, school_calendar
from nycparking.school_calendar import covered, school_day


def _days(first: date, last: date) -> list[date]:
    return [first + timedelta(days=i) for i in range((last - first).days + 1)]


def test_matches_doe_attendance_count():
    # The 2025-26 memo schedules 176 student attendance days (elementary grades). Days
    # that are school days here but have no students in: two conference days, one clerical.
    staff_only = {date(2025, 11, 4), date(2026, 6, 4), date(2026, 6, 5)}
    days = [d for d in _days(date(2025, 9, 4), date(2026, 6, 26)) if school_day(d)]
    assert len([d for d in days if d not in staff_only]) == 176


def test_closed_days():
    assert not school_day(date(2025, 8, 5))  # summer
    assert not school_day(date(2026, 4, 7))  # spring recess
    assert not school_day(date(2026, 12, 28))  # winter recess
    assert not school_day(date(2026, 12, 19))  # Saturday
    assert not school_day(date(2027, 7, 1))  # summer


def test_open_days():
    assert school_day(date(2026, 12, 14))
    assert school_day(date(2025, 9, 2))  # staff return before the students
    assert school_day(date(2025, 11, 4))  # conference day: teachers are in
    assert school_day(date(2026, 1, 26))  # only high schools are off
    assert school_day(date(2026, 11, 3))  # remote Election Day


def test_uncovered_weekdays_count():
    assert not covered(date(2024, 8, 5))
    assert school_day(date(2024, 8, 5))
    assert not school_day(date(2024, 8, 3))  # Saturday


def test_closures_fall_inside_sessions():
    for day in school_calendar.CLOSURES:
        assert any(a <= day <= b for a, b in school_calendar._SESSION_DATES), day


def test_no_school_on_major_holidays():
    for day, (name, major) in holidays.HOLIDAYS.items():
        if major and covered(day):
            assert not school_day(day), name
