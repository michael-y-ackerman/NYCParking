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


class FakeCity:
    """Stands in for the Socrata API: CSV pages ordered by row, and the batch counts query.
    Understands only the queries fetch.py sends."""

    def __init__(self, rows):
        self.rows = rows  # dicts with summons_number, issue_date, plate_id, :created_at
        self.fail_after = None  # raise a dropped connection after this many page requests
        self.page_requests = 0

    def _match(self, where):
        rows = self.rows
        if where and (m := re.search(r":created_at > '([^']+)'", where)):
            rows = [r for r in rows if r[":created_at"] > m.group(1)]
        return rows

    def get(self, url, params, attempts=8):
        rows = self._match(params.get("$where"))
        resp = requests.Response()
        resp.status_code = 200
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


def test_open_years():
    assert fetch.fiscal_year(dt.date(2026, 6, 30)) == 2026
    assert fetch.fiscal_year(dt.date(2026, 7, 1)) == 2027
    # Dec 2026: FY2027 is current, FY2026 ended in June and may still be reloaded.
    assert fetch.open_years(dt.date(2026, 12, 13)) == [2026, 2027]
    assert fetch.open_years(dt.date(2027, 1, 15)) == [2027]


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
