from nycparking import config, fetch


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
