#!/usr/bin/env python3
import sys, json, socket, re, subprocess
SOCK = "/run/haproxy/admin.sock"; STATE_FILE = "/run/haproxy/server-state"
NAME_RE = re.compile(r"^[A-Za-z0-9_.:-]{1,128}$"); STATES = ("ready","drain","maint")
HASH_RE = re.compile(r"^[0-9a-f]{64}\Z")
HELPER = "/opt/shpun-haproxy-bridge/haproxy-apply"
def emit(o): sys.stdout.write(json.dumps(o))
def ask(cmd):
    s=socket.socket(socket.AF_UNIX,socket.SOCK_STREAM); s.settimeout(5)
    s.connect(SOCK); s.sendall((cmd+"\n").encode()); b=b""
    while True:
        d=s.recv(65536)
        if not d: break
        b+=d
    s.close(); return b.decode("utf-8","replace")
def main():
    data=sys.stdin.buffer.read()
    try: req=json.loads(data) if data.strip() else {}
    except Exception: return emit({"ok":False,"error":"bad_request"})
    a=req.get("action","")
    if a=="show-stat": return emit({"ok":True,"raw":ask("show stat")})
    if a=="show-servers-state": return emit({"ok":True,"raw":ask("show servers state")})
    if a in ("set-state","set-weight"):
        be=req.get("backend",""); sv=req.get("server","")
        if not (isinstance(be,str) and isinstance(sv,str) and NAME_RE.match(be) and NAME_RE.match(sv)): return emit({"ok":False,"error":"invalid_name"})
        if a=="set-state":
            st=req.get("state","")
            if st not in STATES: return emit({"ok":False,"error":"invalid_state"})
            cmd="set server %s/%s state %s"%(be,sv,st)
        else:
            w=req.get("weight")
            if not (isinstance(w,int) and 0<=w<=256): return emit({"ok":False,"error":"invalid_weight"})
            cmd="set server %s/%s weight %d"%(be,sv,w)
        try: return emit({"ok":True,"raw":ask(cmd)})
        except Exception: return emit({"ok":False,"error":"socket_error"})
    if a=="persist-state":
        try:
            out=ask("show servers state")
            with open(STATE_FILE,"w") as f: f.write(out)
            return emit({"ok":True,"raw":""})
        except Exception: return emit({"ok":False,"error":"persist_error"})
    if a=="get-config":
        try:
            r=subprocess.run(["sudo","-n",HELPER,"get"],capture_output=True,timeout=10)
            if r.returncode!=0: return emit({"ok":False,"error":"config_read_failed"})
            return emit({"ok":True,"raw":r.stdout.decode("utf-8")})
        except Exception: return emit({"ok":False,"error":"config_read_failed"})
    if a=="apply-config":
        cfg=req.get("config")
        if not (isinstance(cfg,str) and cfg.strip() and len(cfg)<=2000000): return emit({"ok":False,"error":"invalid_config"})
        # sha256 of the config this one was made from: the helper refuses to
        # overwrite any other version. Bytes, not text, so the hashes match.
        base=req.get("baseHash")
        if not (isinstance(base,str) and HASH_RE.match(base)): return emit({"ok":False,"error":"base_hash_required"})
        try:
            r=subprocess.run(["sudo","-n",HELPER,"apply"],input=("expect-sha256 %s\n%s"%(base,cfg)).encode("utf-8"),capture_output=True,timeout=30)
            return emit({"ok":True,"raw":(r.stdout+r.stderr).decode("utf-8","replace")})
        except Exception: return emit({"ok":False,"error":"apply_failed"})
    return emit({"ok":False,"error":"forbidden"})
try: main()
except Exception: emit({"ok":False,"error":"internal"})
