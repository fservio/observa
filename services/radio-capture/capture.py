"""OBS-016B: restricted live radio capture, durable local outbox, no external AI."""
import argparse, base64, concurrent.futures, contextlib, datetime as dt
import fcntl, hashlib, http.client, io, ipaddress, json, logging, os, pathlib
import re, selectors, signal, socket, sqlite3, ssl, subprocess, sys, threading, time, uuid, wave
from urllib.parse import urlsplit
from zoneinfo import ZoneInfo

RATE=16000
UTC=dt.timezone.utc
ID=re.compile(r"[A-Za-z0-9_-]{1,100}\Z")
MAX_WAV=44+RATE*2*120
LOG=logging.getLogger("radio")
STOP=threading.Event()

def require(ok, code):
    if not ok: raise ValueError(code)

def iso(now=None):
    return (now or dt.datetime.now(UTC)).isoformat(timespec="seconds")

def endpoint(url):
    require(isinstance(url,str) and 0<len(url)<=2048 and not any(ord(c)<33 or ord(c)>126 for c in url),"url_invalid")
    u=urlsplit(url)
    require(u.scheme=="https" and u.hostname and u.port in (None,443) and
            not u.username and not u.password and not u.fragment and not u.query and
            re.fullmatch(r"[a-zA-Z0-9.-]+",u.hostname) and not u.hostname.endswith(".") and
            "\\" not in url,"url_policy")
    # Direct, reviewed URL only; no tokenized URLs, playlists or aggregator.
    require(u.hostname not in ("radio-ao-vivo.com","www.radio-ao-vivo.com") and
            not u.hostname.endswith(".radio-ao-vivo.com"),"aggregator_blocked")
    return u.hostname, u.path or "/"

def public_ip(value):
    a=ipaddress.ip_address(value)
    return a.is_global and not (a.is_multicast or a.is_reserved or a.is_loopback or a.is_link_local or a.is_unspecified or
        (a.version==6 and (a.ipv4_mapped is not None or a.sixtofour is not None or a.teredo is not None)))

def resolve(host):
    addresses=list(dict.fromkeys(i[4][0] for i in socket.getaddrinfo(host,443,type=socket.SOCK_STREAM)))
    require(addresses and all(public_ip(a) for a in addresses),"dns_nonpublic")
    return addresses

def allowed_destinations(path):
    data=json.loads(pathlib.Path(path).read_text())
    require(isinstance(data,dict) and 0<len(data)<=100,"empty_firewall_allowlist")
    for host,ips in data.items():
        require(endpoint("https://"+host)[0]==host and isinstance(ips,list) and 0<len(ips)<=32 and
                all(public_ip(ip) for ip in ips),"invalid_firewall_allowlist")
    return data


def deadline_resolve(host,timeout):
    # The resolver may block inside libc. A separate process can be killed on timeout.
    code="import json,socket,sys;print(json.dumps([x[4][0] for x in socket.getaddrinfo(sys.argv[1],443,type=socket.SOCK_STREAM)]))"
    out=subprocess.run([sys.executable,"-I","-S","-c",code,host],capture_output=True,
                       check=True,timeout=timeout,env={"PATH":"/usr/bin:/bin"})
    ips=list(dict.fromkeys(json.loads(out.stdout)))
    require(ips and all(public_ip(ip) for ip in ips),"dns_nonpublic")
    return ips


class PinnedHTTPS(http.client.HTTPSConnection):
    def connect(self):
        require(self.host in self.allowed,"unapproved_hostname")
        ip=next((value for value in deadline_resolve(self.host,min(3,self.budget())) if
                 value in self.allowed[self.host]),None)
        require(ip is not None,"dns_outside_allowlist")
        raw=socket.create_connection((ip,443),self.budget())
        self.active=raw
        if self.expired.is_set():
            raw.close()
            raise TimeoutError("connection_deadline")
        try:
            tls=self._context.wrap_socket(raw,server_hostname=self.host,do_handshake_on_connect=False)
            self.active=tls
            tls.settimeout(min(8,self.budget()))
            tls.do_handshake()
            self.sock=tls
        except BaseException:
            self.interrupt()
            raise

    def budget(self):
        remaining=self.deadline-time.monotonic()
        if remaining<=0: raise TimeoutError("connection_deadline")
        return remaining

    def interrupt(self):
        self.expired.set()
        if self.active is not None:
            with contextlib.suppress(OSError): self.active.shutdown(socket.SHUT_RDWR)
            with contextlib.suppress(OSError): self.active.close()


@contextlib.contextmanager
def request(url,method="GET",body=None,headers=None,timeout=12):
    host,path=endpoint(url)
    c=PinnedHTTPS(host,443,timeout=min(8,timeout),context=ssl.create_default_context())
    c.allowed=allowed_destinations(os.environ.get("RADIO_DESTINATIONS","/config/destinations.json"))
    c.deadline=time.monotonic()+timeout
    c.active=None
    c.expired=threading.Event()
    timer=threading.Timer(timeout,c.interrupt)
    timer.daemon=True
    timer.start()
    try:
        c.request(method,path,body=body,headers=headers or {})
        result=c.getresponse()
        require(not c.expired.is_set(),"connection_deadline")
        require(not 300<=result.status<400,"redirect_refused")
        yield result
    finally:
        timer.cancel()
        c.interrupt()
        c.close()

def hm(x):
    require(isinstance(x,str) and re.fullmatch(r"(?:[01]\d|2[0-3]):[0-5]\d",x),"invalid_time")
    return dt.time.fromisoformat(x)

def valid_id(v): return isinstance(v,str) and ID.fullmatch(v) is not None

def parse_config(path):
    c=json.loads(pathlib.Path(path).read_text())
    require(isinstance(c,dict) and valid_id(c.get("tenant_id")) and type(c.get("enabled")) is bool,"config_identity")
    for k,lo,hi in [("segment_seconds",15,120),("max_parallel",1,16),("spool_max_bytes",2*MAX_WAV,10**10),
                    ("session_seconds",30,300),("delivery_batch",1,20)]:
        require(type(c.get(k)) is int and lo<=c[k]<=hi,"config_"+k)
    require(c["session_seconds"]>=c["segment_seconds"],"session_short")
    require(type(c.get("delivery_enabled")) is bool,"delivery_flag")
    if c["delivery_enabled"]: endpoint(c["ingest_url"])
    require(isinstance(c.get("stations"),list) and len(c["stations"])<=500,"stations")
    seen=set()
    for s in c["stations"]:
        require(isinstance(s,dict) and valid_id(s.get("id")) and s["id"] not in seen and
                valid_id(s.get("authorization_id")) and valid_id(s.get("policy_version")),"station_identity")
        seen.add(s["id"])
        require(all(type(s.get(k)) is bool for k in ("enabled","capture_authorized","transfer_authorized")),"station_flags")
        expiry=dt.datetime.fromisoformat(s["expires_at"])
        require(expiry.tzinfo is not None,"expiry_timezone")
        require(isinstance(s.get("name"),str) and 0<len(s["name"])<=200 and
                isinstance(s.get("municipality"),str) and len(s["municipality"])<=100,"station_metadata")
        require(s.get("format") in ("mp3","aac"),"format")
        ZoneInfo(s["timezone"])
        if s["enabled"]: endpoint(s["stream_url"])
        require(isinstance(s.get("windows"),list) and len(s["windows"])<=30,"windows")
        for w in s["windows"]:
            require(isinstance(w.get("days"),list) and w["days"] and all(type(d) is int and 0<=d<=6 for d in w["days"]),"days")
            require(hm(w["start"])!=hm(w["end"]),"zero_window")
    return c

def grant(c,s,now,transfer=False):
    return (c["enabled"] and s["enabled"] and s["capture_authorized"] and
            (not transfer or (c["delivery_enabled"] and s["transfer_authorized"])) and
            dt.datetime.fromisoformat(s["expires_at"])>now and
            (not c.get("valid_until") or dt.datetime.fromisoformat(c["valid_until"])>now))

def remaining(s,now):
    local=now.astimezone(ZoneInfo(s["timezone"]))
    ends=[]
    for delta in (0,-1):
        date=local.date()+dt.timedelta(days=delta)
        for w in s["windows"]:
            if date.weekday() not in w["days"]: continue
            a,b=hm(w["start"]),hm(w["end"])
            start=dt.datetime.combine(date,a,local.tzinfo)
            end=dt.datetime.combine(date+dt.timedelta(days=int(b<a)),b,local.tzinfo)
            if start<=local<end: ends.append((end.astimezone(UTC)-now.astimezone(UTC)).total_seconds())
    return max([0,*ends])

def canonical(pcm):
    require(0<len(pcm)<=MAX_WAV-44 and len(pcm)%2==0,"pcm_size")
    b=io.BytesIO()
    with wave.open(b,"wb") as f:
        f.setnchannels(1); f.setsampwidth(2); f.setframerate(RATE); f.writeframes(pcm)
    return b.getvalue()

def digest(b): return hashlib.sha256(b).hexdigest()

def decode(stream,fmt,seconds,wall,emit,allowed=lambda:True):
    """Only direct MP3/ADTS AAC bytes reach ffmpeg; no network protocols inside decoder.
    Emits complete clips, discards trailing partial data visibly. Bound bytes, time and output.
    """
    require(fmt in ("mp3","aac") and 15<=seconds<=120 and 0<wall<=300,"decode_limits")
    target=seconds*RATE*2
    max_output=int(wall*RATE*2)
    limit=64*1024*1024
    stop=threading.Event()
    errors=[]

    wrapper=pathlib.Path(__file__).with_name("decode_sandbox.py")
    decoder=[sys.executable,"-I","-S",str(wrapper)] if sys.platform=="linux" else ["ffmpeg"]
    proc=subprocess.Popen(decoder+["-nostdin","-hide_banner","-loglevel","error",
        "-protocol_whitelist","pipe","-f",fmt,"-i","pipe:0","-map","0:a:0","-vn","-sn","-dn",
        "-ac","1","-ar",str(RATE),"-c:a","pcm_s16le","-f","s16le","pipe:1"],
        stdin=subprocess.PIPE,stdout=subprocess.PIPE,stderr=subprocess.DEVNULL,bufsize=0,env={"PATH":"/usr/bin:/bin","LANG":"C"})
    def feed():
        total=0
        try:
            while not stop.is_set():
                data=stream.read(8192)
                if not data: break
                total+=len(data)
                if total>limit: raise ValueError("input_limit")
                view=memoryview(data)
                while view and not stop.is_set():
                    n=os.write(proc.stdin.fileno(),view); view=view[n:]
        except (OSError,ValueError,http.client.HTTPException):
            if not stop.is_set(): errors.append("stream_read")
        finally:
            with contextlib.suppress(OSError,ValueError): proc.stdin.close()
    th=threading.Thread(target=feed,daemon=True); th.start()
    start=time.monotonic(); buf=bytearray(); total=0; count=0; reason="eof"
    try:
        with selectors.DefaultSelector() as sel:
            sel.register(proc.stdout,selectors.EVENT_READ)
            while True:
                if STOP.is_set() or not allowed(): reason="stopped_or_revoked"; break
                if time.monotonic()-start>=wall: reason="session_end"; break
                if total>=max_output: reason="sample_limit"; break
                if not sel.select(timeout=.5): continue
                data=os.read(proc.stdout.fileno(),min(65536,max_output-total))
                if not data: break
                total+=len(data); buf.extend(data)
                while len(buf)>=target:
                    if STOP.is_set() or not allowed(): reason="stopped_or_revoked"; return count,len(buf),reason
                    emit(canonical(bytes(buf[:target])),count)
                    del buf[:target]; count+=1
        if reason=="eof":
            try: rc=proc.wait(timeout=2)
            except subprocess.TimeoutExpired: rc=-1
            if rc or errors: reason="decoder_or_stream_failure"
        return count,len(buf),reason
    finally:
        stop.set()
        if proc.poll() is None:
            proc.terminate()
            try: proc.wait(timeout=2)
            except subprocess.TimeoutExpired: proc.kill(); proc.wait()
        proc.stdout.close()
        # The caller closes the HTTP connection; a blocked read times out.
        th.join(timeout=1)

class Outbox:
    def __init__(self,path,max_bytes):
        self.path=str(path); self.max_bytes=max_bytes
        with self.db() as d:
            d.execute("PRAGMA journal_mode=DELETE")
            d.execute("PRAGMA secure_delete=ON")
            d.execute("""CREATE TABLE IF NOT EXISTS spool_discards(
                id TEXT PRIMARY KEY, reason TEXT NOT NULL, discarded REAL NOT NULL, size INTEGER NOT NULL)""")
            d.execute("""CREATE TABLE IF NOT EXISTS clips(
                id TEXT PRIMARY KEY, meta TEXT NOT NULL, audio BLOB NOT NULL,
                size INTEGER NOT NULL, discard_after REAL, attempts INTEGER NOT NULL DEFAULT 0,
                next_attempt REAL NOT NULL DEFAULT 0)""")
            if "discard_after" not in {column[1] for column in d.execute("PRAGMA table_info(clips)")}:
                d.execute("ALTER TABLE clips ADD COLUMN discard_after REAL")
    @contextlib.contextmanager
    def db(self):
        d=sqlite3.connect(self.path,timeout=10)
        try:
            d.execute("PRAGMA synchronous=FULL")
            d.execute("PRAGMA secure_delete=ON")
            # Bound database pages independently of the logical audio quota. The host volume also constrains journal and logs.
            pages=max(256,self.max_bytes//d.execute("PRAGMA page_size").fetchone()[0]+64)
            d.execute(f"PRAGMA max_page_count={pages:d}")
            yield d
            d.commit()
        except BaseException: d.rollback(); raise
        finally: d.close()
    def status(self):
        with self.db() as d:
            n,b=d.execute("SELECT count(*),coalesce(sum(size),0) FROM clips").fetchone()
            return {"pending":n,"logical_bytes":b,"limit":self.max_bytes,
                "physical_files_bytes":sum(p.stat().st_size for p in pathlib.Path(self.path).parent.glob(pathlib.Path(self.path).name+"*") if p.is_file()),
                "available_volume_bytes":os.statvfs(pathlib.Path(self.path).parent).f_bavail*os.statvfs(pathlib.Path(self.path).parent).f_frsize,
                "discarded":d.execute("SELECT COUNT(*) FROM spool_discards").fetchone()[0]}
    def add(self,meta,audio,retention_days=2,expires_at=None):
        require(len(audio)<=MAX_WAV and digest(audio)==meta["audioHash"],"spool_integrity")
        require(type(retention_days) is int and 1<=retention_days<=2,"spool_retention")
        limit=dt.datetime.fromisoformat(meta["receivedAt"]).timestamp()+retention_days*86400
        if expires_at: limit=min(limit,dt.datetime.fromisoformat(expires_at).timestamp())
        raw=json.dumps(meta,sort_keys=True,separators=(",",":"))
        size=len(audio)+len(raw.encode())
        with self.db() as d:
            d.execute("BEGIN IMMEDIATE")
            if d.execute("SELECT 1 FROM clips WHERE id=?",(meta["recordingId"],)).fetchone():
                raise ValueError("duplicate_local_id")
            require(d.execute("SELECT coalesce(sum(size),0) FROM clips").fetchone()[0]+size<=self.max_bytes,"spool_full")
            d.execute("INSERT INTO clips(id,meta,audio,size,discard_after) VALUES(?,?,?,?,?)",(meta["recordingId"],raw,audio,size,limit))
    def due(self,n):
        with self.db() as d:
            return d.execute("SELECT id,meta,audio,attempts FROM clips WHERE next_attempt<=? ORDER BY rowid LIMIT ?",(time.time(),n)).fetchall()
    def defer(self,id,attempts):
        with self.db() as d: d.execute("UPDATE clips SET attempts=?,next_attempt=? WHERE id=?",
            (attempts+1,time.time()+min(3600,15*2**min(attempts,8)),id))
    def expire(self):
        with self.db() as d:
            d.execute("BEGIN IMMEDIATE")
            deadline="COALESCE(discard_after,unixepoch(json_extract(meta,'$.receivedAt'))+172800)<=?"
            now=time.time()
            d.execute("INSERT OR IGNORE INTO spool_discards SELECT id,'retention',?,size FROM clips WHERE "+deadline,(now,now))
            d.execute("DELETE FROM clips WHERE "+deadline,(now,))
            d.execute("DELETE FROM spool_discards WHERE discarded<?",(time.time()-30*86400,))

    def ack(self,id):
        with self.db() as d: d.execute("DELETE FROM clips WHERE id=?",(id,))

def metadata(c,s,audio,session,index,observed):
    samples=(len(audio)-44)//2
    return {"tenantId":c["tenant_id"],"sourceId":s["id"],"recordingId":uuid.uuid4().hex,"revision":"1",
        "authorizationId":s["authorization_id"],"policyVersion":s["policy_version"],
        "audioHash":digest(audio),"startSample":0,"endSample":samples,"sampleRate":RATE,
        "captureSession":session,"clipIndex":index,"receivedAt":observed,
        "timestampPrecision":"clip_interval","origin":"live_stream"}

def matching(c,s):
    return next((x for x in c["stations"] if x["id"]==s["id"]),None)

def capture(path,c,s,outbox):
    session=uuid.uuid4().hex
    def allowed():
        try:
            cur=parse_config(path); x=matching(cur,s); now=dt.datetime.now(UTC)
            return bool(x and cur["tenant_id"]==c["tenant_id"] and x==s and grant(cur,x,now) and remaining(x,now)>0)
        except Exception: return False
    if not allowed(): return 0,"not_authorized"
    now=dt.datetime.now(UTC)
    wall=min(c["session_seconds"],remaining(s,now),(dt.datetime.fromisoformat(s["expires_at"])-now).total_seconds())
    if wall<c["segment_seconds"]: return 0,"window_short"
    state=outbox.status()
    require(state["logical_bytes"]+MAX_WAV+4096<=outbox.max_bytes and state["available_volume_bytes"]>=2*MAX_WAV,
            "spool_full")
    def emit(audio,i):
        outbox.add(metadata(c,s,audio,session,i,iso()),audio,s.get("retention_days",2),s["expires_at"])
    with request(s["stream_url"],headers={"Accept-Encoding":"identity","Icy-MetaData":"0","User-Agent":"ObservaRadioCapture/0.2"},timeout=wall) as r:
        require(r.status==200,"stream_http")
        expected={"mp3":{"audio/mpeg","audio/mp3"},"aac":{"audio/aac","audio/aacp","audio/x-aac"}}[s["format"]]
        require(r.getheader("Content-Type","").split(";")[0].strip().lower() in expected and
                r.getheader("Content-Encoding","identity").lower()=="identity" and
                not r.getheader("icy-metaint"),"stream_type")
        # Headers, DNS and TLS spend the same absolute connection budget.
        count,tail,reason=decode(r,s["format"],c["segment_seconds"],
                                 max(.01,min(wall,(dt.datetime.fromisoformat(s["expires_at"])-dt.datetime.now(UTC)).total_seconds())),emit,allowed)
        if tail: LOG.warning("station=%s discarded_pcm_bytes=%d",s["id"],tail)
        return count,reason

def deliver(path,outbox,send=request):
    c=parse_config(path)
    if not c["enabled"] or not c["delivery_enabled"]: return 0
    token=os.environ.get("OBSERVA_INGEST_TOKEN","")
    require(16<=len(token)<=2048 and token.isascii() and not any(ord(x)<33 or ord(x)>126 for x in token),"missing_token")
    done=0
    for id,raw,audio,attempts in outbox.due(c["delivery_batch"]):
        try:
            cur=parse_config(path); m=json.loads(raw)
            s=next((x for x in cur["stations"] if x["id"]==m["sourceId"]),None)
            require(s and cur["ingest_url"]==c["ingest_url"] and cur["tenant_id"]==m["tenantId"] and grant(cur,s,dt.datetime.now(UTC),True) and
                s["authorization_id"]==m["authorizationId"] and s["policy_version"]==m["policyVersion"],"delivery_blocked")
            require(id==m["recordingId"] and digest(audio)==m["audioHash"],"delivery_integrity")
            body=json.dumps({"manifest":m,"audioBase64":base64.b64encode(audio).decode()},separators=(",",":")).encode()
            with send(cur["ingest_url"],"POST",body,{"Content-Type":"application/json","Authorization":"Bearer "+token,"Idempotency-Key":id}) as r:
                require(r.status in (200,201),"ingest_http")
                b=r.read(4097); require(len(b)<=4096,"ack_size")
                ack=json.loads(b)
                require(ack=={"accepted":True,"recordingId":id,"audioHash":m["audioHash"]},"ack_mismatch")
            outbox.ack(id); done+=1
        except Exception:
            outbox.defer(id,attempts)
            LOG.warning("delivery_deferred id=%s",id)
    return done

def refresh_policy(base,dest):
    require(os.environ.get("RADIO_LIVE_CAPTURE")=="true" and os.environ.get("RADIO_FIREWALL_READY")=="true","local_gate")
    settings=base["ingest_url"]
    require(settings.endswith("/api/internal/radio/ingest"),"receiver_route")
    token=os.environ.get("OBSERVA_INGEST_TOKEN","")
    require(re.fullmatch(r"[0-9a-f]{64}",token) is not None,"service_token")
    with request(settings.removesuffix("/ingest")+"/config",headers={"Authorization":"Bearer "+token},timeout=6) as r:
        require(r.status==200,"config_unavailable")
        data=r.read(256001)
        require(len(data)<=256000,"config_size")
    server=json.loads(data)
    expiry=dt.datetime.fromisoformat(server["valid_until"])
    require(server["tenant_id"]==base["tenant_id"] and dt.datetime.now(UTC)<expiry<=dt.datetime.now(UTC)+dt.timedelta(seconds=35),
            "config_lease")
    effective=dict(base)
    effective.update(stations=server["stations"],valid_until=server["valid_until"],
        enabled=base["enabled"] and server["enabled"] is True,
        delivery_enabled=base["delivery_enabled"] and server["delivery_enabled"] is True)
    pending=dest.with_suffix(".tmp")
    pending.write_text(json.dumps(effective),encoding="utf-8")
    parse_config(pending)
    pending.replace(dest)


def serve(path,spool):
    c=parse_config(path)
    spool=pathlib.Path(spool); spool.parent.mkdir(parents=True,exist_ok=True,mode=0o700)
    with open(str(spool)+".lock","a") as lock:
        fcntl.flock(lock,fcntl.LOCK_EX|fcntl.LOCK_NB)
        outbox=Outbox(spool,c["spool_max_bytes"])
        effective=pathlib.Path("/tmp/observa-radio-effective.json")
        active={}; cooldown={}; failures={}
        next_policy=0
        next_expiry=0
        with concurrent.futures.ThreadPoolExecutor(max_workers=c["max_parallel"]) as pool:
            with concurrent.futures.ThreadPoolExecutor(max_workers=1) as delivery_pool:
                transfer=None
                while not STOP.is_set():
                    try:
                        local=parse_config(path)
                        if not local["enabled"] or os.environ.get("RADIO_LIVE_CAPTURE")!="true" or os.environ.get("RADIO_FIREWALL_READY")!="true":
                            effective.unlink(missing_ok=True)
                        if time.monotonic()>=next_policy:
                            next_policy=time.monotonic()+10
                            if local["enabled"]:
                                try: refresh_policy(local,effective)
                                except Exception: LOG.warning("policy_refresh_unavailable")
                        if time.monotonic()>=next_expiry:
                            next_expiry=time.monotonic()+60
                            outbox.expire()
                        cur=parse_config(effective) if effective.exists() else {**local,"enabled":False}
                        now=dt.datetime.now(UTC)
                        for sid,f in list(active.items()):
                            if not f.done(): continue
                            try:
                                count,reason=f.result()
                                LOG.info("station=%s clips=%d state=%s",sid,count,reason)
                                good=count>0 and reason in ("session_end","sample_limit")
                            except Exception:
                                LOG.warning("station=%s capture_failed",sid); good=False
                            failures[sid]=0 if good else min(failures.get(sid,0)+1,8)
                            cooldown[sid]=time.monotonic()+(1 if good else min(300,5*2**failures[sid]))
                            del active[sid]
                        # Fairness: least recently scheduled first; bounded concurrency.
                        for s in sorted(cur["stations"],key=lambda x:cooldown.get(x["id"],0)):
                            sid=s["id"]
                            if len(active)>=min(c["max_parallel"],cur["max_parallel"]): break
                            if sid in active or cooldown.get(sid,0)>time.monotonic(): continue
                            if grant(cur,s,now) and remaining(s,now)>=cur["segment_seconds"]:
                                active[sid]=pool.submit(capture,effective,cur,s,outbox)
                                cooldown[sid]=time.monotonic()
                        if transfer is None or transfer.done():
                            if transfer:
                                try: transfer.result()
                                except Exception: LOG.warning("delivery_unavailable")
                            if cur["delivery_enabled"] and cur["enabled"]: transfer=delivery_pool.submit(deliver,effective,outbox)
                    except Exception: LOG.warning("configuration_or_scheduler_error")
                    STOP.wait(2)
        LOG.info("capture_stopped")

def main():
    os.umask(0o077)
    parser=argparse.ArgumentParser()
    parser.add_argument("command",choices=["validate","status","serve","demo"])
    parser.add_argument("--config",default="stations.json")
    parser.add_argument("--spool",default="data/outbox.sqlite")
    args=parser.parse_args()
    logging.basicConfig(level=logging.INFO,format="%(asctime)s %(levelname)s %(message)s")
    for sig in (signal.SIGTERM,signal.SIGINT): signal.signal(sig,lambda *_: STOP.set())
    c=parse_config(args.config)
    if args.command=="validate": print("configuration_valid; network_not_tested"); return
    if args.command=="serve": serve(args.config,args.spool); return
    if args.command=="status":
        pathlib.Path(args.spool).parent.mkdir(parents=True,exist_ok=True)
        print(json.dumps(Outbox(args.spool,c["spool_max_bytes"]).status())); return
    # Explicit offline demo, no persist or external access.
    audio=subprocess.check_output(["ffmpeg","-v","error","-f","lavfi","-i","sine=frequency=440:duration=16",
                                   "-f","mp3","pipe:1"])
    clips=[]
    count,tail,reason=decode(io.BytesIO(audio),"mp3",15,25,lambda a,i:clips.append(a))
    print(json.dumps({"synthetic":True,"clips":count,"bytes":sum(map(len,clips)),"discarded_pcm_bytes":tail,"state":reason}))
    require(count==1,"demo_failed")
if __name__=="__main__": main()
