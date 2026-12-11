"""NYC parking holidays: days when alternate side parking (street cleaning) is suspended.

On every day listed here, street-cleaning (alternate side) rules are off. On *major legal
holidays* (major=True) parking meters are off too, and only rules that apply seven days a
week (e.g. "No Standing Anytime") stay in effect.

Sources (NYC DOT's yearly "Alternate Side Parking Rules Suspension Calendar"):
- 2025, 2026: https://www.nyc.gov/html/dot/downloads/pdf/asp-calendar-2025.pdf and
  .../asp-calendar-2026.pdf (checked 2026-12-11).
- 2015: DOT's 2015 calendar as reprinted by NYS Senator Jose Peralta,
  https://www.nysenate.gov/sites/default/files/articles/attachments/Peralta%20529%20NYC_Parking_Calendar%202015%20%283%29.pdf
- 2016 (January-June only, all that FY2016 needs): DOT's 2016 calendar as reported by
  DNAinfo, https://www.dnainfo.com/new-york/20151125/midtown/heres-when-alternate-side-parking-will-be-suspended-2016
Each list was checked against the tickets: street-cleaning tickets (code 21) on these
days are rare (see notes/M4.md).

Not listed: emergency suspensions (snow, storms), which DOT announces day by day.

To add a fiscal year (July-June), copy both calendar years from DOT's PDFs
(nyc.gov/dot/asprules). `covered()` says which days this list knows about.
"""

from datetime import date, timedelta

# (date, name, major legal holiday)
_LIST: list[tuple[str, str, bool]] = [
    # --- 2015 ---
    ("2015-01-01", "New Year's Day", True),
    ("2015-01-19", "Martin Luther King Jr.'s Birthday", False),
    ("2015-02-12", "Lincoln's Birthday", False),
    ("2015-02-16", "Washington's Birthday", False),
    ("2015-02-18", "Ash Wednesday", False),
    ("2015-02-19", "Lunar New Year", False),
    ("2015-03-05", "Purim", False),
    ("2015-04-02", "Holy Thursday", False),
    ("2015-04-03", "Good Friday", False),
    ("2015-04-04", "Passover", False),
    ("2015-04-05", "Passover", False),
    ("2015-04-09", "Holy Thursday (Orthodox)", False),
    ("2015-04-10", "Good Friday (Orthodox); Passover (7th day)", False),
    ("2015-04-11", "Passover (8th day)", False),
    ("2015-05-14", "Solemnity of the Ascension", False),
    ("2015-05-24", "Shavuot", False),
    ("2015-05-25", "Memorial Day; Shavuot", True),
    ("2015-07-03", "Independence Day (observed)", True),
    ("2015-07-04", "Independence Day", True),
    ("2015-07-17", "Eid al-Fitr", False),
    ("2015-07-18", "Eid al-Fitr", False),
    ("2015-07-19", "Eid al-Fitr", False),
    ("2015-08-15", "Feast of the Assumption", False),
    ("2015-09-07", "Labor Day", True),
    ("2015-09-14", "Rosh Hashanah", False),
    ("2015-09-15", "Rosh Hashanah", False),
    ("2015-09-23", "Yom Kippur; Eid al-Adha", False),
    ("2015-09-24", "Eid al-Adha", False),
    ("2015-09-25", "Eid al-Adha", False),
    ("2015-09-28", "Succoth", False),
    ("2015-09-29", "Succoth", False),
    ("2015-10-05", "Shemini Atzereth", False),
    ("2015-10-06", "Simchas Torah", False),
    ("2015-10-12", "Columbus Day", False),
    ("2015-11-01", "All Saints' Day", False),
    ("2015-11-03", "Election Day", False),
    ("2015-11-11", "Veterans Day; Diwali", False),
    ("2015-11-26", "Thanksgiving Day", True),
    ("2015-12-08", "Immaculate Conception", False),
    ("2015-12-25", "Christmas Day", True),
    # --- 2016 (January-June) ---
    ("2016-01-01", "New Year's Day", True),
    ("2016-01-18", "Martin Luther King Jr.'s Birthday", False),
    ("2016-02-08", "Lunar New Year", False),
    ("2016-02-10", "Ash Wednesday", False),
    ("2016-02-12", "Lincoln's Birthday", False),
    ("2016-02-15", "Washington's Birthday", False),
    ("2016-03-24", "Holy Thursday; Purim", False),
    ("2016-03-25", "Good Friday", False),
    ("2016-04-23", "Passover", False),
    ("2016-04-24", "Passover", False),
    ("2016-04-28", "Holy Thursday (Orthodox)", False),
    ("2016-04-29", "Good Friday (Orthodox); Passover (7th day)", False),
    ("2016-04-30", "Passover (8th day)", False),
    ("2016-05-05", "Solemnity of the Ascension", False),
    ("2016-05-30", "Memorial Day", True),
    ("2016-06-12", "Shavuot", False),
    ("2016-06-13", "Shavuot", False),
    # --- 2025 ---
    ("2025-01-01", "New Year's Day", True),
    ("2025-01-06", "Three Kings' Day", False),
    ("2025-01-20", "Martin Luther King Jr.'s Birthday", False),
    ("2025-01-28", "Lunar New Year's Eve", False),
    ("2025-01-29", "Lunar New Year", False),
    ("2025-02-12", "Lincoln's Birthday", False),
    ("2025-02-17", "Washington's Birthday", False),
    ("2025-02-28", "Losar", False),
    ("2025-03-05", "Ash Wednesday", False),
    ("2025-03-14", "Purim", False),
    ("2025-03-31", "Eid al-Fitr", False),
    ("2025-04-01", "Eid al-Fitr", False),
    ("2025-04-13", "Passover", False),
    ("2025-04-14", "Passover", False),
    ("2025-04-17", "Holy Thursday (and Orthodox)", False),
    ("2025-04-18", "Good Friday (and Orthodox)", False),
    ("2025-04-19", "Passover (7th day)", False),
    ("2025-04-20", "Passover (8th day)", False),
    ("2025-05-26", "Memorial Day", True),
    ("2025-05-29", "Solemnity of the Ascension", False),
    ("2025-06-02", "Shavuot", False),
    ("2025-06-03", "Shavuot", False),
    ("2025-06-06", "Eid al-Adha", False),
    ("2025-06-07", "Eid al-Adha", False),
    ("2025-06-19", "Juneteenth", False),
    ("2025-07-04", "Independence Day", True),
    ("2025-08-03", "Tisha B'Av", False),
    ("2025-08-15", "Feast of the Assumption", False),
    ("2025-09-01", "Labor Day", True),
    ("2025-09-23", "Rosh Hashanah", False),
    ("2025-09-24", "Rosh Hashanah", False),
    ("2025-10-02", "Yom Kippur", False),
    ("2025-10-07", "Succoth", False),
    ("2025-10-08", "Succoth", False),
    ("2025-10-13", "Columbus Day", False),
    ("2025-10-14", "Shemini Atzereth", False),
    ("2025-10-15", "Simchas Torah", False),
    ("2025-10-20", "Diwali", False),
    ("2025-11-01", "All Saints' Day", False),
    ("2025-11-04", "Election Day", False),
    ("2025-11-11", "Veterans Day", False),
    ("2025-11-27", "Thanksgiving Day", True),
    ("2025-12-08", "Immaculate Conception", False),
    ("2025-12-25", "Christmas Day", True),
    # --- 2026 ---
    ("2026-01-01", "New Year's Day", True),
    ("2026-01-06", "Three Kings' Day", False),
    ("2026-01-19", "Martin Luther King Jr.'s Birthday", False),
    ("2026-02-12", "Lincoln's Birthday", False),
    ("2026-02-16", "Washington's Birthday; Lunar New Year's Eve", False),
    ("2026-02-17", "Lunar New Year", False),
    ("2026-02-18", "Ash Wednesday; Losar", False),
    ("2026-03-03", "Purim", False),
    ("2026-03-20", "Eid al-Fitr", False),
    ("2026-03-21", "Eid al-Fitr", False),
    ("2026-04-02", "Holy Thursday; Passover", False),
    ("2026-04-03", "Good Friday; Passover", False),
    ("2026-04-08", "Passover (7th day)", False),
    ("2026-04-09", "Passover (8th day); Holy Thursday (Orthodox)", False),
    ("2026-04-10", "Good Friday (Orthodox)", False),
    ("2026-05-14", "Solemnity of the Ascension", False),
    ("2026-05-22", "Shavuot", False),
    ("2026-05-23", "Shavuot", False),
    ("2026-05-25", "Memorial Day", True),
    ("2026-05-27", "Eid al-Adha", False),
    ("2026-05-28", "Eid al-Adha", False),
    ("2026-06-19", "Juneteenth", False),
    ("2026-07-03", "Independence Day (observed)", True),
    ("2026-07-04", "Independence Day", True),
    ("2026-07-23", "Tisha B'Av", False),
    ("2026-08-15", "Feast of the Assumption", False),
    ("2026-09-07", "Labor Day", True),
    ("2026-09-12", "Rosh Hashanah", False),
    ("2026-09-13", "Rosh Hashanah", False),
    ("2026-09-21", "Yom Kippur", False),
    ("2026-09-26", "Succoth", False),
    ("2026-09-27", "Succoth", False),
    ("2026-10-03", "Shemini Atzereth", False),
    ("2026-10-04", "Simchas Torah", False),
    ("2026-10-12", "Columbus Day", False),
    ("2026-11-01", "All Saints' Day", False),
    ("2026-11-03", "Election Day", False),
    ("2026-11-08", "Diwali", False),
    ("2026-11-11", "Veterans Day", False),
    ("2026-11-26", "Thanksgiving Day", True),
    ("2026-12-08", "Immaculate Conception", False),
    ("2026-12-25", "Christmas Day", True),
]

# Spans of days the list is complete for (first, last), inclusive.
_COVERED: list[tuple[date, date]] = [
    (date(2015, 1, 1), date(2016, 6, 30)),
    (date(2025, 1, 1), date(2026, 12, 31)),
]

HOLIDAYS: dict[date, tuple[str, bool]] = {
    date.fromisoformat(d): (name, major) for d, name, major in _LIST
}


def covered(day: date) -> bool:
    """Whether the list is complete for this day (so a day not in it is a normal day)."""
    return any(a <= day <= b for a, b in _COVERED)


def asp_suspended(day: date) -> bool:
    """Street cleaning (alternate side parking) is suspended on this day."""
    return day in HOLIDAYS


def meters_suspended(day: date) -> bool:
    """A major legal holiday: parking meters are off too."""
    return HOLIDAYS.get(day, ("", False))[1]


def days_between(first: date, last: date) -> list[date]:
    """Holidays from first to last, inclusive."""
    n = (last - first).days
    return [d for d in (first + timedelta(days=i) for i in range(n + 1)) if d in HOLIDAYS]
