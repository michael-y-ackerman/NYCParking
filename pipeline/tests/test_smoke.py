import duckdb

import nycparking


def test_package_imports():
    assert nycparking.__doc__


def test_duckdb_runs():
    assert duckdb.sql("select 42").fetchall() == [(42,)]
