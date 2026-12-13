"""Explicit Alsharq laboratory form changes requested 2026-12-13.
Local fields are not represented as recovered Royal Lab source formats.
Historical result snapshots and prices are never changed.
"""
import json

OPTIONS=("Positive","Negative")
SPECS=(
    ("14","30","NOVA_LOCAL_MALARIA_PF","P. falciparum",1),
    ("14","30","NOVA_LOCAL_MALARIA_PV","P. vivax",2),
    ("79","417","NOVA_LOCAL_ASO_QUAL","ASO",1),
)
LOCAL_CODES=tuple(s[2] for s in SPECS)

def local_rows(c):
    rows=[]
    for tid,old,code,label,position in SPECS:
        found=c.execute("""SELECT p.id,p.name,m.source_test_id,m.source_format_id
            FROM hospital_lab_parameters p JOIN hospital_lab_tests t ON t.id=p.test_id
            LEFT JOIN royal_lab_nova_parameter_metadata m ON m.nova_parameter_id=p.id
            WHERE t.code=? AND p.code=?""",("ROYAL-"+tid,code)).fetchall()
        if len(found)>1 or (found and tuple(found[0][1:])!=(label,tid,code)):
            raise RuntimeError("Local laboratory parameter identity changed: "+code)
        rows.extend(r[0] for r in found)
    return rows

def prepare(c):
    # Existing importer verifies original source fields before local overrides.
    # Only our own local fields are suspended, inside its existing savepoint.
    ids=local_rows(c)
    for pid in ids:
        c.execute("UPDATE hospital_lab_parameters SET active=0 WHERE id=?",(pid,))
    return len(ids)

def apply(c, catalog, param_schema):
    from hospital.royallab_nova_ict_malaria_reconciliation import _proven_source
    _proven_source(catalog)
    candidates=[t for t in catalog if str(t.get("source_test_id"))=="79"]
    if len(candidates)!=1 or candidates[0]["name"].strip()!="SEROLOGY(Quantitative)":
        raise RuntimeError("Exact ASO panel not found")
    fields=[f for f in candidates[0]["fields"] if str(f.get("source_format_id"))=="417"]
    if len(fields)!=1 or (str(fields[0]["source_analyte_id"]),fields[0]["label"].strip(),fields[0]["unit"].strip().upper())!=("234","ASO","IU/ML"):
        raise RuntimeError("Exact ASO source format changed")
    options=json.dumps([{"id":str(i+1),"label":v,"active":True}
                        for i,v in enumerate(OPTIONS)])
    for tid,old,code,label,position in SPECS:
        test=c.execute("SELECT id FROM hospital_lab_tests WHERE code=?",("ROYAL-"+tid,)).fetchone()
        if not test: raise RuntimeError("Expected laboratory test missing")
        test_id=test[0]
        original=c.execute("SELECT id FROM hospital_lab_parameters WHERE test_id=? AND code=?",
                           (test_id,"ROYAL_FMT_"+old)).fetchone()
        if not original: raise RuntimeError("Original laboratory parameter missing")
        c.execute("UPDATE hospital_lab_parameters SET active=0 WHERE id=?",(original[0],))
        row=c.execute("SELECT id FROM hospital_lab_parameters WHERE test_id=? AND code=?",
                      (test_id,code)).fetchone()
        if row:
            pid=row[0]
            c.execute("UPDATE hospital_lab_parameters SET active=1 WHERE id=?",(pid,))
        else:
            pid=c.execute("""INSERT INTO hospital_lab_parameters(test_id,code,name,unit,active)
                VALUES(?,?,?,'',1)""",(test_id,code,label)).lastrowid
            if "sort_order" in param_schema:
                c.execute("UPDATE hospital_lab_parameters SET sort_order=? WHERE id=?",(position,pid))
        c.execute("""INSERT INTO royal_lab_nova_parameter_metadata
            (nova_parameter_id,source_test_id,source_format_id,kind,options_json,
             numeric_ranges_json,text_ranges_json) VALUES(?,?,?,'select',?,'[]','[]')
            ON CONFLICT(nova_parameter_id) DO UPDATE SET kind='select',options_json=excluded.options_json""",
            (pid,tid,code,options))
    return len(SPECS)

def validate(c,data):
    if not isinstance(data,dict) or type(data.get("item_id")) is not int:
        return
    item=data["item_id"]
    own=c.execute("""SELECT t.code FROM hospital_order_items i JOIN hospital_lab_tests t
                     ON t.id=i.test_id WHERE i.id=?""",(item,)).fetchone()
    if not own or own[0] not in ("ROYAL-14","ROYAL-79"):return
    for entry in data.get("values",[]) or []:
        if not isinstance(entry,dict) or type(entry.get("line_id")) is not int:continue
        row=c.execute("SELECT code FROM hospital_lab_lines WHERE item_id=? AND id=?",
                      (item,entry["line_id"])).fetchone()
        if row and row[0] in LOCAL_CODES and entry.get("value") not in ("",None,*OPTIONS):
            raise ValueError("Select Positive or Negative for this qualitative result")
