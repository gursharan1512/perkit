# Read a Chrome extension's LevelDB (.ldb tables + .log) into {key: value}. Latest sequence wins.
import sys, os, glob, struct, json
def varint(b, p):
    r = s = 0
    while True:
        c = b[p]; p += 1; r |= (c & 0x7f) << s; s += 7
        if c < 128: return r, p
def snappy(b):
    n, p = varint(b, 0); out = bytearray()
    while p < len(b):
        t = b[p]; p += 1; k = t & 3
        if k == 0:
            l = t >> 2
            if l >= 60: nb = l - 59; l = int.from_bytes(b[p:p+nb], 'little'); p += nb
            l += 1; out += b[p:p+l]; p += l
        else:
            if k == 1: l = ((t >> 2) & 7) + 4; off = ((t >> 5) << 8) | b[p]; p += 1
            elif k == 2: l = (t >> 2) + 1; off = int.from_bytes(b[p:p+2], 'little'); p += 2
            else: l = (t >> 2) + 1; off = int.from_bytes(b[p:p+4], 'little'); p += 4
            for _ in range(l): out.append(out[-off])
    return bytes(out)
def block(f, off, size):
    f.seek(off); raw = f.read(size + 5); data, typ = raw[:size], raw[size]
    return snappy(data) if typ == 1 else data
def entries(b):
    nrest = struct.unpack('<I', b[-4:])[0]; end = len(b) - 4 - 4 * nrest; p = 0; key = b''
    while p < end:
        shared, p = varint(b, p); ns, p = varint(b, p); vl, p = varint(b, p)
        key = key[:shared] + b[p:p+ns]; p += ns; val = b[p:p+vl]; p += vl
        yield key, val
store = {}
def put(k, seq, typ, v):
    if k not in store or store[k][0] <= seq: store[k] = (seq, typ, v)
D = sys.argv[1]
for t in glob.glob(D + '/*.ldb'):
    with open(t, 'rb') as f:
        f.seek(-48, 2); foot = f.read(48); p = 0
        _, p = varint(foot, p); _, p = varint(foot, p); io, p = varint(foot, p); isz, p = varint(foot, p)
        for _, h in entries(block(f, io, isz)):
            o, q = varint(h, 0); s, q = varint(h, q)
            for ik, v in entries(block(f, o, s)):
                tag = struct.unpack('<Q', ik[-8:])[0]; put(ik[:-8], tag >> 8, tag & 0xff, v)
for lg in glob.glob(D + '/*.log'):
    data = open(lg, 'rb').read(); recs, buf, i, B = [], b'', 0, 32768
    while i < len(data):
        off = i % B
        if B - off < 7: i += B - off; continue
        length, typ = struct.unpack('<H', data[i+4:i+6])[0], data[i+6]
        payload = data[i+7:i+7+length]; i += 7 + length
        if typ == 1: recs.append(payload)
        elif typ == 2: buf = payload
        elif typ == 3: buf += payload
        elif typ == 4: recs.append(buf + payload); buf = b''
        elif typ == 0: break
    for r in recs:
        seq = struct.unpack('<Q', r[:8])[0]; p = 12; n = 0
        try:
            while p < len(r):
                t = r[p]; p += 1; kl, p = varint(r, p); k = r[p:p+kl]; p += kl
                if t == 1: vl, p = varint(r, p); put(k, seq + n, 1, r[p:p+vl]); p += vl
                else: put(k, seq + n, 0, b'')
                n += 1
        except Exception: pass
DB = {k.decode(): json.loads(v) for k, (s, t, v) in store.items() if t == 1}
