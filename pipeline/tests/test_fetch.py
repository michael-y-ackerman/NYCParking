import csv
import datetime as dt
import io
import json
import re

import duckdb
import pytest
import requests

from nycparking import config, fetch

A = "2026-08-18T23:07:37.446Z"
B = "2026-09-17T19:30:50.612Z"


def _catalog(datasets):
    """A catalog API response listing (name, id) pairs."""
    resp = requests.Response()
    resp.status_code = 200
    results = [{"resource": {"name": name, "id": i}} for name, i in datasets]
    resp._content = json.dumps({"results": results}).encode()
    return resp


def _name(fy):
    return f"Parking Violations Issued - Fiscal Year {fy}"


@pytest.fixture(autouse=True)
def datasets(monkeypatch):
    """Each test starts with its own copy of the known list and an unasked catalog."""
    monkeypatch.setattr(config, "TICKET_DATASETS", dict(config.TICKET_DATASETS))
    fetch.catalog_datasets.cache_clear()
    yield
    fetch.catalog_datasets.cache_clear()


class FakeCity:
    """Stands in for the Socrata API: the catalog, CSV pages ordered by row, and the count
    queries. Understands only the queries fetch.py sends."""

    def __init__(self, rows):
        self.rows = rows  # dicts with summons_number, issue_date, plate_id, :created_at
        self.fail_after = None  # raise a dropped connection after this many page requests
        self.page_requests = 0
        self.datasets = {2026: "old-year", 2027: "current"}  # what the catalog lists
        self.data_urls = []

    def _match(self, where):
        rows = self.rows
        if where and (m := re.search(r"issue_date between '([^']+)' and '([^']+)'", where)):
            rows = [r for r in rows if m.group(1) <= r["issue_date"] <= m.group(2)]
        if where and (m := re.search(r":created_at > '([^']+)'", where)):
            rows = [r for r in rows if r[":created_at"] > m.group(1)]
        return rows

    def get(self, url, params, attempts=8):
        if url.endswith("/api/catalog/v1"):
            return _catalog([(_name(fy), i) for fy, i in self.datasets.items()])
        self.data_urls.append(url)
        rows = self._match(params.get("$where"))
        resp = requests.Response()
        resp.status_code = 200
        if params.get("$select") == "count(*) as n":
            resp._content = json.dumps([{"n": str(len(rows))}]).encode()
            return resp
        if url.endswith(".json"):
            counts = {}
            for r in rows:
                counts[r[":created_at"]] = counts.get(r[":created_at"], 0) + 1
            body = [{":created_at": c, "n": str(n)} for c, n in counts.items()]
            resp._content = json.dumps(body).encode()
            return resp
        if self.fail_after is not None and self.page_requests >= self.fail_after:
            raise requests.exceptions.ChunkedEncodingError("Connection reset by peer")
        self.page_requests += 1
        off, lim = int(params["$offset"]), int(params["$limit"])
        out = io.StringIO()
        w = csv.DictWriter(
            out, fieldnames=["summons_number", "issue_date", "plate_id", ":created_at"]
        )
        w.writeheader()
        w.writerows(rows[off : off + lim])
        resp._content = out.getvalue().encode()
        return resp


def _rows(prefix, n, created, issue_date="2026-08-01T00:00:00.000"):
    return [
        {
            "summons_number": f"{prefix}{i:03d}",
            "issue_date": issue_date,
            "plate_id": "SECRET",
            ":created_at": created,
        }
        for i in range(n)
    ]


@pytest.fixture
def city(tmp_path, monkeypatch):
    monkeypatch.setattr(config, "RAW_DIR", tmp_path)
    monkeypatch.setattr(fetch, "PAGE_SIZE", 4)
    fake = FakeCity(_rows("1", 10, A))
    monkeypatch.setattr(fetch, "_get", fake.get)
    return fake


def _read(tmp_path, fy=2027):
    f = tmp_path / f"fy={fy}" / "tickets.parquet"
    rel = duckdb.sql(f"select * from read_parquet('{f.as_posix()}', hive_partitioning=false)")
    return rel.columns, rel.order("summons_number").fetchall()


def test_fetch_year_skips_a_year_already_on_disk(tmp_path, monkeypatch):
    monkeypatch.setattr(config, "RAW_DIR", tmp_path)
    year_dir = tmp_path / "fy=2026"
    year_dir.mkdir()
    (year_dir / "tickets.parquet").write_bytes(b"already here")

    def no_network(*args, **kwargs):
        raise AssertionError("should not download an existing year")

    monkeypatch.setattr(fetch, "_get", no_network)

    assert fetch.fetch_year(2026, None) == -1
    assert (year_dir / "tickets.parquet").read_bytes() == b"already here"


def test_full_download_writes_pages_into_one_file(city, tmp_path):
    assert fetch.fetch_year(2027, None) == 10
    cols, rows = _read(tmp_path)
    assert cols == ["summons_number", "issue_date", fetch.CREATED]  # plate_id dropped
    assert len(rows) == 10 and rows[0][2] == A
    assert not (tmp_path / "fy=2027" / "_pages").exists()


def test_a_stopped_download_resumes_from_saved_pages(city, tmp_path):
    city.fail_after = 2
    with pytest.raises(requests.exceptions.ChunkedEncodingError):
        fetch.fetch_year(2027, None)
    assert len(list((tmp_path / "fy=2027" / "_pages").glob("*.parquet"))) == 2

    city.fail_after = None
    city.page_requests = 0
    assert fetch.fetch_year(2027, None) == 10
    assert city.page_requests == 1  # only the last page was fetched again
    _, rows = _read(tmp_path)
    assert len({r[0] for r in rows}) == 10


def test_update_adds_only_new_batches_and_replaces_repeats(city, tmp_path):
    fetch.fetch_year(2027, None)
    # The next batch: 3 late tickets, 2 new ones, and one stored ticket sent again, corrected.
    corrected = {**city.rows[0], "issue_date": "2026-08-02T00:00:00.000", ":created_at": B}
    city.rows += _rows("2", 5, B) + [corrected]
    city.page_requests = 0

    assert fetch.fetch_year(2027, None, update=True) == 6
    assert city.page_requests == 2  # 6 rows, page size 4: the old batch isn't fetched again
    _, rows = _read(tmp_path)
    assert len(rows) == 15
    assert [r for r in rows if r[0] == "1000"] == [("1000", "2026-08-02T00:00:00.000", B)]

    city.page_requests = 0
    assert fetch.fetch_year(2027, None, update=True) == 0  # nothing new
    assert city.page_requests == 0


def test_update_downloads_everything_again_after_a_reload(city, tmp_path):
    fetch.fetch_year(2027, None)
    city.rows = _rows("1", 12, B)  # the city replaced the dataset: batch A is gone
    assert fetch.fetch_year(2027, None, update=True) == 12
    _, rows = _read(tmp_path)
    assert {r[2] for r in rows} == {B}


@pytest.mark.parametrize(
    ("local", "remote", "expected"),
    [
        (None, {A: 5}, "full"),  # no file, or one from before socrata_created_at
        ({A: 5}, {A: 5}, None),
        ({A: 5}, {A: 5, B: 3}, A),
        ({A: 4}, {A: 5, B: 3}, A),  # a later batch replaced one of A's tickets
        ({A: 5}, {A: 6, B: 3}, A),
        ({A: 5}, {B: 9}, "full"),  # batch A is gone: reloaded
        ({A: 5}, {A: 3}, "full"),  # batch A shrank
        ({B: 5}, {A: 2, B: 5}, "full"),  # an older batch appeared
    ],
)
def test_plan_update(local, remote, expected):
    assert fetch.plan_update(local, remote) == expected


def test_a_year_that_moved_is_read_from_its_new_dataset(city, tmp_path):
    fetch.fetch_year(2027, None)
    # Next summer: FY2027 moves to a new ID and FY2028 takes over the old one.
    city.datasets = {2027: "moved", 2028: "current"}
    fetch.catalog_datasets.cache_clear()
    city.data_urls = []
    city.rows = _rows("1", 12, B)

    assert fetch.fetch_year(2027, None, update=True) == 12
    assert all("/resource/moved." in url for url in city.data_urls)


def test_another_years_tickets_never_overwrite_a_stored_year(city, tmp_path):
    fetch.fetch_year(2027, None)
    before = (tmp_path / "fy=2027" / "tickets.parquet").read_bytes()
    city.rows = _rows("9", 12, B, issue_date="2027-08-01T00:00:00.000")  # FY2028's

    with pytest.raises(SystemExit, match="another year"):
        fetch.fetch_year(2027, None, update=True)
    assert (tmp_path / "fy=2027" / "tickets.parquet").read_bytes() == before


def test_a_year_missing_from_the_catalog_is_not_downloaded(city, tmp_path):
    del city.datasets[2027]  # still in the known list, which must not be used
    with pytest.raises(SystemExit, match="no dataset named"):
        fetch.fetch_year(2027, None)
    assert city.data_urls == []


def test_catalog_takes_only_exact_and_unambiguous_names(monkeypatch):
    listed = [
        (_name(2027), "a"),
        (_name(2028), "b"),
        (_name(2028), "c"),
        ("Copy of " + _name(2029), "d"),
        ("Open Parking and Camera Violations", "e"),
    ]
    monkeypatch.setattr(fetch, "_get", lambda *a, **k: _catalog(listed))
    assert fetch.catalog_datasets() == {2027: "a"}


def test_open_years(monkeypatch):
    assert fetch.fiscal_year(dt.date(2026, 6, 30)) == 2026
    assert fetch.fiscal_year(dt.date(2026, 7, 1)) == 2027
    listed = [(_name(2026), "a"), (_name(2027), "b")]
    monkeypatch.setattr(fetch, "_get", lambda *a, **k: _catalog(listed))
    # Dec 2026: FY2027 is current, FY2026 ended in June and may still be reloaded.
    assert fetch.open_years(dt.date(2026, 12, 13)) == [2026, 2027]
    assert fetch.open_years(dt.date(2027, 1, 15)) == [2027]
    # FY2028 has no dataset: left out at first, listed (so the run fails) after 90 days.
    assert fetch.open_years(dt.date(2027, 9, 29)) == [2027]
    assert fetch.open_years(dt.date(2027, 9, 30)) == [2027, 2028]


def test_open_years_finds_a_new_year_by_itself(monkeypatch):
    listed = [(_name(2027), "a"), (_name(2028), "b")]
    monkeypatch.setattr(fetch, "_get", lambda *a, **k: _catalog(listed))
    assert fetch.open_years(dt.date(2027, 8, 20)) == [2027, 2028]
    assert config.TICKET_DATASETS == {2027: "a", 2028: "b"}  # the workflow checks this


def test_open_years_without_the_catalog_uses_the_known_list(monkeypatch, capsys):
    def down(*args, **kwargs):
        raise requests.ConnectionError("down")

    monkeypatch.setattr(fetch, "_get", down)
    assert fetch.open_years(dt.date(2026, 12, 13)) == [2026, 2027]
    out = capsys.readouterr()
    assert out.out == "" and "catalog" in out.err


def test_get_retries_a_dropped_connection(monkeypatch):
    calls = []

    def flaky_get(url, params, headers, timeout):
        calls.append(1)
        if len(calls) < 3:
            raise requests.exceptions.ChunkedEncodingError("Connection reset by peer")
        resp = requests.Response()
        resp.status_code = 200
        return resp

    monkeypatch.setattr(fetch.requests, "get", flaky_get)
    monkeypatch.setattr(fetch.time, "sleep", lambda s: None)
    assert fetch._get("https://example.invalid", {}).status_code == 200
    assert len(calls) == 3
