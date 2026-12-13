"""Real pinned-source, disposable SQLite tests for the three Dec 13 changes."""
import json
import sqlite3
import unittest
from pathlib import Path
from hospital.royallab_catalog_audit import SOURCE
from hospital.royallab_existing_catalog_replacement import replace_catalog
from hospital.royallab_existing_line_overlay import overlay_existing_order_lines
from hospital.royallab_nova_ict_malaria_reconciliation import validate_save_payload
from hospital.nova_lab_dec13_overrides import validate, LOCAL_CODES

class Dec13LabTests(unittest.TestCase):
    def test_real_catalog_two_species_and_exact_aso_preserve_history(self):
        library=json.loads(SOURCE.read_text(encoding="utf-8-sig"))
        with sqlite3.connect(":memory:") as db:
            db.executescript("""
            CREATE TABLE hospital_lab_tests(id INTEGER PRIMARY KEY,code TEXT UNIQUE,name TEXT,active INTEGER DEFAULT 1,price INTEGER DEFAULT 0);
            CREATE TABLE hospital_lab_parameters(id INTEGER PRIMARY KEY,test_id INTEGER,code TEXT,name TEXT,unit TEXT,active INTEGER DEFAULT 1,sort_order INTEGER DEFAULT 0,reference_all TEXT DEFAULT '',reference_male TEXT DEFAULT '',reference_female TEXT DEFAULT '',UNIQUE(test_id,code));
            CREATE TABLE hospital_order_items(id INTEGER PRIMARY KEY,test_id INTEGER,order_id INTEGER,result_status TEXT DEFAULT 'pending',result_version INTEGER DEFAULT 0,result_text TEXT DEFAULT '');
            CREATE TABLE hospital_lab_lines(id INTEGER PRIMARY KEY,item_id INTEGER,parameter_id INTEGER,code TEXT,name TEXT,unit TEXT DEFAULT '',reference_range TEXT DEFAULT '',value TEXT DEFAULT '',UNIQUE(item_id,code));
            CREATE TABLE hospital_lab_revisions(id INTEGER PRIMARY KEY,item_id INTEGER);
            """)
            replace_catalog(db,library,approved=True)
            pf_test=db.execute("SELECT id FROM hospital_lab_tests WHERE code='ROYAL-14'").fetchone()[0]
            aso_test=db.execute("SELECT id FROM hospital_lab_tests WHERE code='ROYAL-79'").fetchone()[0]
            db.execute("UPDATE hospital_lab_tests SET price=9000 WHERE id=?",(pf_test,))
            db.execute("UPDATE hospital_lab_tests SET price=12000 WHERE id=?",(aso_test,))
            db.execute("INSERT INTO hospital_order_items VALUES(101,?,1,'approved',1,'')",(pf_test,))
            db.execute("INSERT INTO hospital_order_items VALUES(102,?,2,'approved',1,'')",(aso_test,))
            for item,test,code,name,unit,val in [(101,pf_test,'ROYAL_FMT_30','I.C.T for Malaria','','Positive'),(102,aso_test,'ROYAL_FMT_417','ASO','IU/ML','250')]:
                pid=db.execute("SELECT id FROM hospital_lab_parameters WHERE test_id=? AND code=?",(test,code)).fetchone()[0]
                db.execute("INSERT INTO hospital_lab_lines(item_id,parameter_id,code,name,unit,value) VALUES(?,?,?,?,?,?)",(item,pid,code,name,unit,val))
            history=db.execute("SELECT * FROM hospital_lab_lines ORDER BY id").fetchall()
            replace_catalog(db,library,approved=True,local_dec13=True)
            def active(test):
                return db.execute("SELECT id,code,name,unit FROM hospital_lab_parameters WHERE test_id=? AND active=1 ORDER BY sort_order,id",(test,)).fetchall()
            pf=active(pf_test)
            self.assertEqual([(r[1],r[2]) for r in pf],[(LOCAL_CODES[0],"P. falciparum"),(LOCAL_CODES[1],"P. vivax")])
            aso=[r for r in active(aso_test) if r[1]==LOCAL_CODES[2]]
            self.assertEqual(len(aso),1)
            self.assertEqual(aso[0][2:],("ASO",""))
            self.assertFalse(any(r[1]=="ROYAL_FMT_417" for r in active(aso_test)))
            self.assertTrue(any(r[1]=="ROYAL_FMT_682" for r in active(aso_test)))
            self.assertEqual(db.execute("SELECT price FROM hospital_lab_tests WHERE id=?",(pf_test,)).fetchone()[0],9000)
            self.assertEqual(db.execute("SELECT price FROM hospital_lab_tests WHERE id=?",(aso_test,)).fetchone()[0],12000)
            self.assertEqual(db.execute("SELECT * FROM hospital_lab_lines ORDER BY id").fetchall(),history)
            replace_catalog(db,library,approved=True,local_dec13=True)
            self.assertEqual(active(pf_test),pf)
            self.assertEqual(db.execute("SELECT * FROM hospital_lab_lines ORDER BY id").fetchall(),history)
            self.assertEqual(db.execute("SELECT COUNT(*) FROM hospital_lab_tests WHERE active=1").fetchone()[0],367)
            # Exact same production overlay and independent parameter IDs.
            for item,test,fields in [(201,pf_test,pf),(202,aso_test,aso)]:
                db.execute("INSERT INTO hospital_order_items(id,test_id,order_id) VALUES(?,?,?)",(item,test,item))
                lines=[]
                for pid,code,name,unit in fields:
                    lid=db.execute("INSERT INTO hospital_lab_lines(item_id,parameter_id,code,name,unit) VALUES(?,?,?,?,?)",(item,pid,code,name,unit)).lastrowid
                    lines.append(dict(id=lid,parameter_id=pid,code=code,name=name,value=""))
                detail=overlay_existing_order_lines(db,{"items":[{"id":item,"lines":lines}]})
                for line in detail["items"][0]["lines"]:
                    self.assertEqual(line["royal_lab_field"]["options"],["Positive","Negative"])
                    self.assertEqual(line["royal_lab_field"]["kind"],"select")
                values=[{"line_id":line["id"],"value":"Positive" if i==0 else "Negative"} for i,line in enumerate(lines)]
                validate(db,{"item_id":item,"values":values})
                if item==201:validate_save_payload(db,{"item_id":item,"values":values})
                with self.assertRaises(ValueError):
                    validate(db,{"item_id":item,"values":[{"line_id":lines[0]["id"],"value":"invalid"}]})

    def test_only_right_margin_and_portrait_retained(self):
        css=(Path(__file__).resolve().parents[1]/".github/ci/nova_lab_portrait_print.css").read_text(encoding="utf-8")
        self.assertIn("@page { size: A4 portrait; margin: 11mm 20mm 12mm 12mm; }",css)
        self.assertIn("table-layout:fixed!important",css)

if __name__=="__main__":
    unittest.main()
