"""Future dedicated hospital server launcher. TLS certificate required when binding to a LAN address.
Does NOT claim this SQLite pilot is approved for production multi-workstation deployments.
"""
from __future__ import annotations
import os,ssl,sys
from pathlib import Path
import app

def main():
    host=os.getenv('NOVA30_BIND','127.0.0.1')
    port=int(os.getenv('NOVA30_COMMERCIAL_PORT','18793'))
    local=Path(os.getenv('NOVA30_COMMERCIAL_DATA_DIR') or str(Path(os.getenv('PROGRAMDATA') or (Path.home()/'.local'/'share'))/'NOVACommercialPharmacy30')).expanduser().resolve()
    local.mkdir(parents=True,exist_ok=True)
    app.ROOT=Path(getattr(sys,'_MEIPASS',Path(__file__).resolve().parent))
    app.DATA=local;app.DB=local/'commercial_pharmacy.sqlite3'
    cert,key=os.getenv('NOVA30_TLS_CERT'),os.getenv('NOVA30_TLS_KEY')
    if host not in ('127.0.0.1','localhost','::1') and not (cert and key):
        raise SystemExit('LAN requires a local trusted TLS certificate and key (NOVA30_TLS_CERT/KEY)')
    app.init_db(preload_catalog=True);app.start_automatic_backups()
    server=app.ThreadServer((host,port),app.Handler)
    if cert and key:
        ctx=ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
        ctx.minimum_version=ssl.TLSVersion.TLSv1_2
        ctx.load_cert_chain(cert,key)
        server.socket=ctx.wrap_socket(server.socket,server_side=True)
    print('NOVA Commercial Pharmacy server listening on',host,port,flush=True)
    try:server.serve_forever()
    finally:server.server_close()

if __name__=='__main__':main()
