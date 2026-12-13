"""Prepare a direct Royal Lab -> existing NOVA lab-table replacement.

No new laboratory UI. The importer targets hospital_lab_tests and
hospital_lab_parameters. It never deletes historical orders/results or prints.
Requires explicit schema verification before any writes.
"""
import json
import sqlite3
from hospital.royallab_native_result_form import native_catalog
from hospital.royallab_nova_parameter_plan import source_code
from hospital.royallab_nova_gtt_photo_reconciliation import reconcile_in_existing_nova
from hospital.royallab_nova_ict_malaria_reconciliation import reconcile_in_existing_nova as reconcile_ict_malaria
from hospital.royallab_nova_ict_typhoid_reconciliation import reconcile_in_existing_nova as reconcile_ict_typhoid
from hospital.royallab_nova_ptinr_photo_reconciliation import reconcile_in_existing_nova as reconcile_ptinr
from hospital.royallab_nova_departments import (
    DEPARTMENT_SCHEMA, PREVIOUS_AUTO_ARABIC_CATEGORIES,
    for_source_test, verify_original_departments)

TESTS = "hospital_lab_tests"
PARAMETERS = "hospital_lab_parameters"

def _field_active(field):
    """Honor explicit inactive flags from the source; preserve unknown as before."""
    return 0 if field.get("active") in (False, 0, "False", "false", "0") else 1

def _columns(conn, table):
    return {r[1]: r for r in conn.execute("PRAGMA table_info(" + table + ")")}

def _required_columns(conn):
    tests = _columns(conn, TESTS)
    params = _columns(conn, PARAMETERS)
    if not {"id","code","name"}.issubset(tests):
        raise RuntimeError("NOVA tests schema differs: expected id/code/name")
    if not {"id","test_id","code","name","unit"}.issubset(params):
        raise RuntimeError("NOVA parameter schema differs: expected id/test_id/code/name/unit")
    if "active" not in tests:
        raise RuntimeError("NOVA test active column missing: cannot safely hide old catalogue")
    if "active" not in params:
        raise RuntimeError("NOVA parameter active column missing: result resolver requires active=1")
    return tests, params

def replacement_plan(conn, library):
    if not isinstance(conn, sqlite3.Connection):
        raise TypeError("SQLite connection required")
    tests_schema, params_schema = _required_columns(conn)
    catalog = native_catalog(library)
    tests = catalog["tests"]
    # Real source always supplies LaboratoryID. CI's synthetic fixture may not,
    # so check for completeness whenever this is sourced from real metadata.
    if any(str(t.get("source_department_id") or "").strip() for t in tests):
        verify_original_departments(catalog)
    if len(tests) != 367 or len({t["source_test_id"] for t in tests}) != 367:
        raise RuntimeError("Royal Lab source tests incomplete")
    new_codes = ["ROYAL-" + t["source_test_id"] for t in tests]
    if len(set(new_codes)) != 367:
        raise RuntimeError("Duplicate Royal Lab NOVA codes")
    if any(not t["name"].strip() for t in tests):
        raise RuntimeError("Unnamed Royal Lab test")
    missing_fields = [f for t in tests for f in t["fields"] if not f["source_format_id"]]
    unsupported_fields = [(t["source_test_id"],f.get("source_format_id")) for t in tests for f in t["fields"] if f.get("kind") in ("unknown","related")]
    if missing_fields or unsupported_fields:
        raise RuntimeError("Royal Lab source has unresolved result formats: missing=%d unsupported=%d" % (len(missing_fields),len(unsupported_fields)))
    duplicate_fields = [t["source_test_id"] for t in tests if len([str(f["source_format_id"]) for f in t["fields"] if f["source_format_id"] is not None]) != len({str(f["source_format_id"]) for f in t["fields"] if f["source_format_id"] is not None})]
    if duplicate_fields:
        raise RuntimeError("Duplicate Royal Lab result format IDs in tests: " + ", ".join(duplicate_fields[:10]))
    return {"tests": tests, "new_codes": new_codes,
            "existing_tests": conn.execute("SELECT COUNT(*) FROM " + TESTS).fetchone()[0],
            "source_field_count": sum(len(t["fields"]) for t in tests),
            "source_fields_needing_review": len(missing_fields),
            "tests_schema": sorted(tests_schema),
            "parameters_schema": sorted(params_schema),
            "can_preserve_historical_orders": True,
            "will_delete_patient_data": False,
            "will_modify_printing": False}

def replace_catalog(conn, library, *, approved=False, local_dec13=False):
    """Explicit opt-in only; atomic transaction; preserve old rows for old orders.

    Hides old catalogue rows using active=0. Reuses original NOVA tables so
    existing search and ordering UI can see Royal Lab tests. Does not change
    order, cashier, print, or pharmacy implementation.
    """
    plan = replacement_plan(conn, library)
    if approved is not True:
        raise PermissionError("Explicit approval of NOVA lab catalogue replacement required")
    tests_schema, params_schema = _required_columns(conn)
    # Reject unknown NOT NULL columns unless the database itself supplies defaults.
    for table, schema, supplied in (
        (TESTS, tests_schema, {"code","name","active","price"}),
        (PARAMETERS, params_schema, {"test_id","code","name","unit","active"})):
        unsupported = [name for name,row in schema.items()
                       if row[3] and row[4] is None and not row[5] and name not in supplied]
        if unsupported:
            raise RuntimeError("Required columns need explicit NOVA mapping in " +
                               table + ": " + ", ".join(unsupported))
    # Never silently override manually edited clinical catalogue rows.
    existing_royal = conn.execute(
        "SELECT code FROM hospital_lab_tests WHERE code LIKE 'ROYAL-%'").fetchall()
    unexpected = sorted({row[0] for row in existing_royal} - set(plan["new_codes"]))
    if unexpected:
        raise RuntimeError("Unexpected existing ROYAL-prefixed tests: " +
                           ", ".join(unexpected[:10]))
    # Never change active clinical catalogues while a source definition is unresolved.
    conn.execute("SAVEPOINT royal_catalog_replacement")
    try:
        # Never delete old test/parameter IDs: historical lab orders may reference them.
        conn.execute("UPDATE hospital_lab_tests SET active=0 WHERE code NOT LIKE 'ROYAL-%'")
        conn.execute("""CREATE TABLE IF NOT EXISTS royal_lab_nova_parameter_metadata (
            nova_parameter_id INTEGER PRIMARY KEY,
            source_test_id TEXT NOT NULL,
            source_format_id TEXT NOT NULL,
            kind TEXT NOT NULL,
            options_json TEXT NOT NULL,
            numeric_ranges_json TEXT NOT NULL,
            text_ranges_json TEXT NOT NULL
        )""")
        from hospital import nova_lab_dec13_overrides as dec13
        local_count = dec13.prepare(conn) if local_dec13 else 0
        # NO executescript() inside the SAVEPOINT: SQLite would commit it.
        for statement in DEPARTMENT_SCHEMA.split(";"):
            if statement.strip():
                conn.execute(statement)
        for test in plan["tests"]:
            code = "ROYAL-" + test["source_test_id"]
            source_group = for_source_test(test)
            category = source_group["category"]
            row = conn.execute("SELECT id FROM hospital_lab_tests WHERE code=?", (code,)).fetchone()
            if row:
                test_id = row[0]
                # Retain administrator categories. Repair original default
                # Other/empty or our OWN previous Arabic importer value only
                # when the source-provenance metadata confirms its origin.
                if "category" in tests_schema:
                    old_category = conn.execute(
                        "SELECT category FROM hospital_lab_tests WHERE id=?",
                        (test_id,)).fetchone()[0]
                    old_record = conn.execute("""SELECT nova_display_department
                        FROM royal_lab_nova_department_metadata
                        WHERE nova_test_id=?""",(test_id,)).fetchone()
                    importer_owned_arabic = (
                        old_category in PREVIOUS_AUTO_ARABIC_CATEGORIES
                        and old_record is not None
                        and old_record[0] == old_category)
                    new_category = (category if (
                        not str(old_category or "").strip()
                        or str(old_category).strip().casefold() == "other"
                        or importer_owned_arabic)
                        else old_category)
                    conn.execute("""UPDATE hospital_lab_tests
                         SET name=?,active=1,category=? WHERE id=?""",
                         (test["name"],new_category,test_id))
                else:
                    conn.execute("UPDATE hospital_lab_tests SET name=?,active=1 WHERE id=?",
                                 (test["name"],test_id))
            else:
                columns = ["code","name","active"]
                values = [code,test["name"],1]
                if "price" in tests_schema:
                    columns.append("price")
                    values.append(0)
                if "category" in tests_schema:
                    columns.append("category")
                    values.append(category)
                cur = conn.execute("INSERT INTO hospital_lab_tests(" + ",".join(columns) +
                                   ") VALUES (" + ",".join("?" for _ in values) + ")",values)
                test_id = cur.lastrowid
            conn.execute("""INSERT INTO royal_lab_nova_department_metadata
                (nova_test_id,source_test_id,source_department_id,
                 original_department_name,nova_display_department,assignment_kind)
                VALUES(?,?,?,?,?,?)
                ON CONFLICT(nova_test_id) DO UPDATE SET
                   source_test_id=excluded.source_test_id,
                   source_department_id=excluded.source_department_id,
                   original_department_name=excluded.original_department_name,
                   nova_display_department=excluded.nova_display_department,
                   assignment_kind=excluded.assignment_kind""",
                (test_id,source_group["source_test_id"],
                 source_group["source_department_id"],
                 source_group["original_department_name"],category,
                 source_group["assignment_kind"]))
            for index, field in enumerate(test["fields"]):
                sid = field["source_format_id"]
                if sid is None:
                    continue
                param_code = source_code(sid)
                row = conn.execute("SELECT id FROM hospital_lab_parameters WHERE test_id=? AND code=?",
                                   (test_id,param_code)).fetchone()
                active = _field_active(field)
                if row:
                    conn.execute("UPDATE hospital_lab_parameters SET name=?,unit=?,active=? WHERE id=?",
                                 (field["label"],field["unit"],active,row[0]))
                else:
                    conn.execute("INSERT INTO hospital_lab_parameters(test_id,code,name,unit,active) VALUES(?,?,?,?,?)",
                                 (test_id,param_code,field["label"],field["unit"],active))
        # Source options/ranges remain attached to original NOVA parameter IDs.
        for test in plan["tests"]:
            code = "ROYAL-" + test["source_test_id"]
            test_id = conn.execute("SELECT id FROM hospital_lab_tests WHERE code=?", (code,)).fetchone()[0]
            for field in test["fields"]:
                if field["source_format_id"] is None:
                    continue
                parameter_id = conn.execute(
                    "SELECT id FROM hospital_lab_parameters WHERE test_id=? AND code=?",
                    (test_id, source_code(field["source_format_id"]))).fetchone()[0]
                conn.execute("""INSERT INTO royal_lab_nova_parameter_metadata
                    (nova_parameter_id,source_test_id,source_format_id,kind,options_json,
                     numeric_ranges_json,text_ranges_json) VALUES(?,?,?,?,?,?,?)
                    ON CONFLICT(nova_parameter_id) DO UPDATE SET
                     kind=excluded.kind,options_json=excluded.options_json,
                     numeric_ranges_json=excluded.numeric_ranges_json,
                     text_ranges_json=excluded.text_ranges_json""",
                    (parameter_id,test["source_test_id"],str(field["source_format_id"]),
                     field["kind"],json.dumps(field["options"],ensure_ascii=False),
                     json.dumps(field["numeric_ranges"],ensure_ascii=False),
                     json.dumps(field["text_ranges"],ensure_ascii=False)))
        # Royal Lab TestID 14 contains Positive/Negative options from its own
        # ResultFormatID 30, but the original analyte is inactive. The lab's
        # screenshot shows NOVA's single-text RESULT fallback. Restore that
        # *exact* source field by an explicit documented hospital override.
        ict_malaria_fields = 0
        source_test_14 = next(t for t in plan["tests"] if t["source_test_id"] == "14")
        if source_test_14["name"].strip().casefold()=="ict fof malaria":
            ict_malaria_fields = reconcile_ict_malaria(conn,plan["tests"])
        # The original TestID 309 Typhoid ICT has THREE active analytes
        # but no ResultFormats. Apply the hospital's explicit screenshot
        # Positive/Negative override on those SAME parameter IDs only.
        # TestID 347 and Widal TestID 115 are deliberately untouched.
        source_test_309 = next(t for t in plan["tests"]
                               if t["source_test_id"] == "309")
        if source_test_309["name"].strip() == "ICT for Typhoid":
            reconcile_ict_typhoid(conn, plan["tests"], params_schema)
        # Local hospital photo confirms two PT/INR fields and references.
        # This alters ONLY new TestID 22 order-entry parameters, never print
        # templates, existing patient result lines, bills or source definitions.
        source_test_22 = next(t for t in plan["tests"]
                              if t["source_test_id"] == "22")
        if source_test_22["name"].strip() == "PT/INR":
            reconcile_ptinr(conn, plan["tests"], params_schema)
        # G.T.T TestID 240 was wrongly linked to ALP in the recovered source.
        # Repair the actual NOVA test using the hospital's 0/1/2-hour chart;
        # keep original ALP parameter and all historical result data unchanged.
        photo_gtt_fields = 0
        source_test_240 = next(t for t in plan["tests"]
                               if t["source_test_id"] == "240")
        if (source_test_240["name"].strip().casefold() == "g.t.t"
                and len(source_test_240["fields"]) == 1
                and source_test_240["fields"][0]["label"].strip() == "ALP"):
            photo_gtt_fields = reconcile_in_existing_nova(
                conn, plan["tests"], params_schema)
        count = conn.execute("SELECT COUNT(*) FROM hospital_lab_tests WHERE code LIKE 'ROYAL-%' AND active=1").fetchone()[0]
        if count != 367:
            raise RuntimeError("NOVA replacement count mismatch")
        department_rows = conn.execute("""SELECT COUNT(*) FROM royal_lab_nova_department_metadata m
            JOIN hospital_lab_tests t ON t.id=m.nova_test_id
            WHERE t.code LIKE 'ROYAL-%'""").fetchone()[0]
        if department_rows != 367:
            raise RuntimeError("Royal Lab department metadata incomplete")
        active_legacy = conn.execute(
            "SELECT COUNT(*) FROM hospital_lab_tests WHERE active=1 AND code NOT LIKE 'ROYAL-%'").fetchone()[0]
        if active_legacy:
            raise RuntimeError("Legacy NOVA tests still active after replacement")
        expected_parameters = sum(len(t["fields"]) for t in plan["tests"]) + photo_gtt_fields + local_count
        actual_metadata = conn.execute(
            "SELECT COUNT(*) FROM royal_lab_nova_parameter_metadata").fetchone()[0]
        if actual_metadata != expected_parameters:
            raise RuntimeError("Royal Lab parameter metadata count mismatch: %d != %d" %
                               (actual_metadata,expected_parameters))
        missing_metadata = conn.execute("""SELECT COUNT(*) FROM hospital_lab_parameters p
            JOIN hospital_lab_tests t ON t.id=p.test_id
            LEFT JOIN royal_lab_nova_parameter_metadata m ON m.nova_parameter_id=p.id
            WHERE t.code LIKE 'ROYAL-%' AND m.nova_parameter_id IS NULL
""").fetchone()[0]
        if missing_metadata:
            raise RuntimeError("Royal Lab NOVA parameters missing result metadata")
        if local_dec13:
            dec13.apply(conn, plan["tests"], params_schema)
        conn.execute("RELEASE SAVEPOINT royal_catalog_replacement")
    except BaseException:
        conn.execute("ROLLBACK TO SAVEPOINT royal_catalog_replacement")
        conn.execute("RELEASE SAVEPOINT royal_catalog_replacement")
        raise
    return {"active_royal_lab_tests":367,"historical_tests_preserved":True,
            "gtt_photo_reconciled_fields":photo_gtt_fields,
            "ict_malaria_original_dropdown_fields":ict_malaria_fields,
            "department_metadata_rows":367,
            "source_fields_needing_review":plan["source_fields_needing_review"]}
