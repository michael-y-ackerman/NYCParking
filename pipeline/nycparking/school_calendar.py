"""NYC public school calendar, for parking rules that apply only on school days (R2).

DOT (nyc.gov/html/dot/html/motorist/parking-regulations.shtml, section "Parking in School
Zones") allows parking when school is in recess, but keeps the restrictions when a school
is open for summer sessions, teacher meetings or similar, even without students. So here a
school day is any weekday the schools aren't closed: staff-only days (conference, clerical,
professional development) count, and so do days only some grades attend and remote days.

Outside summer, the closures are the citywide DOE ones. Summer break counts as closed,
although a school that hosts a summer program keeps its restrictions (signs don't say
which school they belong to). Private schools' own calendars aren't modeled.

Sources (NYC Public Schools, checked 2026-12-14):
- 2025-26: https://infohub.nyced.org/docs/default-source/default-document-library/2025-2026-school-calendar-memo.pdf
- 2026-27: https://www.schools.nyc.gov/docs/default-source/sections/calendar/2026-27-school-year-calendar.pdf

To add a school year: add its session and closures, and move _COVERED's end.
TODO(follow-up): add 2027-28 once published (by August 2027), and older years if E1 or M6
need them.
"""

from datetime import date, timedelta

# (first day anyone is in school, last day for students) per school year. Staff return two
# weekdays before the students. The 2026-27 calendar doesn't list those two days; they're
# assumed to be September 8-9, as in 2025-26.
_SESSIONS: list[tuple[str, str]] = [
    ("2025-09-02", "2026-06-26"),
    ("2026-09-08", "2027-06-28"),
]

# Weekday closures inside the sessions (first, last), inclusive.
_CLOSURES: list[tuple[str, str, str]] = [
    # --- 2025-26 ---
    ("2025-09-23", "2025-09-24", "Rosh Hashanah"),
    ("2025-10-02", "2025-10-02", "Yom Kippur"),
    ("2025-10-13", "2025-10-13", "Italian Heritage/Indigenous Peoples' Day"),
    ("2025-10-20", "2025-10-20", "Diwali"),
    ("2025-11-11", "2025-11-11", "Veterans Day"),
    ("2025-11-27", "2025-11-28", "Thanksgiving Recess"),
    ("2025-12-24", "2026-01-02", "Winter Recess"),
    ("2026-01-19", "2026-01-19", "Martin Luther King Jr. Day"),
    ("2026-02-16", "2026-02-20", "Midwinter Recess"),
    ("2026-03-20", "2026-03-20", "Eid al-Fitr"),
    ("2026-04-02", "2026-04-10", "Spring Recess"),
    ("2026-05-25", "2026-05-25", "Memorial Day"),
    ("2026-05-27", "2026-05-27", "Eid al-Adha"),
    ("2026-06-19", "2026-06-19", "Juneteenth"),
    # --- 2026-27 ---
    ("2026-09-21", "2026-09-21", "Yom Kippur"),
    ("2026-10-12", "2026-10-12", "Italian Heritage/Indigenous Peoples' Day"),
    ("2026-11-11", "2026-11-11", "Veterans Day"),
    ("2026-11-26", "2026-11-27", "Thanksgiving Recess"),
    ("2026-12-24", "2027-01-01", "Winter Recess"),
    ("2027-01-18", "2027-01-18", "Martin Luther King Jr. Day"),
    ("2027-02-15", "2027-02-19", "Midwinter Recess"),
    ("2027-03-09", "2027-03-09", "Eid al-Fitr"),
    ("2027-03-26", "2027-03-26", "Good Friday"),
    ("2027-04-22", "2027-04-30", "Spring Recess"),
    ("2027-05-17", "2027-05-17", "Eid al-Adha"),
    ("2027-05-31", "2027-05-31", "Memorial Day"),
]

# Days the calendar is complete for (first, last), inclusive: from the summer before the
# first school year to the end of the summer after the last one.
_COVERED: tuple[date, date] = (date(2025, 7, 1), date(2027, 8, 31))

_SESSION_DATES = [(date.fromisoformat(a), date.fromisoformat(b)) for a, b in _SESSIONS]


def _closures() -> dict[date, str]:
    out = {}
    for first, last, name in _CLOSURES:
        a, b = date.fromisoformat(first), date.fromisoformat(last)
        for i in range((b - a).days + 1):
            day = a + timedelta(days=i)
            if day.weekday() < 5:
                out[day] = name
    return out


CLOSURES: dict[date, str] = _closures()


def covered(day: date) -> bool:
    """Whether the calendar knows this day."""
    return _COVERED[0] <= day <= _COVERED[1]


def school_day(day: date) -> bool:
    """Whether school-day parking rules are in force on this day.

    A day the calendar doesn't cover counts if it's a weekday: better to warn about a
    rule that's off than to miss one that's on.
    """
    if day.weekday() >= 5:
        return False
    if not covered(day):
        return True
    return any(a <= day <= b for a, b in _SESSION_DATES) and day not in CLOSURES
