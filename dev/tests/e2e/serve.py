# HTTPS server for the end-to-end test (run.mjs starts it). Every host name is mapped here by Chrome:
#   capitaloneoffers.com/feed         -> c1.html (fake Capital One Offers page)
#   capitaloneoffers.com/feed/<ref>   -> its offer list as JSON (page 1, or page 2 with cursor=NEXT)
#   any other host                    -> store.html (a store's website)
# Usage: python3 -I serve.py <cert.pem> <key.pem> <port>   (made-up data only)
import http.server, json, os, ssl, sys
HERE = os.path.dirname(os.path.abspath(__file__))

def item(site, name, where, deal, sources):
    return {'merchantTLD': site, 'merchantDisplayName': name, 'type': 'Standard', 'id': 'ID' * 150,
            'imageSrc': 'x', 'text': where, 'buttonText': deal, 'offerSources': sources}

PAGE1 = {'cursor': 'NEXT', 'accountRef': 'SECRETREF', 'data': [
    item('storeaaa.com', 'Store A', 'Online', '2% back', ['affiliate']),
    item('storebbb.com', 'Store B', 'In-Store & Online', 'Up to 21% back', ['affiliate', 'cardLinked']),
    item('coffeeplace.com', 'Coffee Place', 'In-Store & In-App', 'Spend $5, earn $5', ['cardLinked']),
    item('gammathree.com', 'Store Gamma', 'Online', '3% back', ['affiliate']),
]}
PAGE2 = {'cursor': None, 'data': [item('storeddd.com', 'Store D', 'Online', '6% back', ['affiliate'])]}

class H(http.server.BaseHTTPRequestHandler):
    def do_GET(self):
        host = (self.headers.get('Host') or '').split(':')[0]
        path = self.path.split('?')[0]
        if host == 'capitaloneoffers.com' and path.startswith('/feed/'):
            body, kind = json.dumps(PAGE2 if 'cursor=NEXT' in self.path else PAGE1).encode(), 'application/json'
        else:
            name = 'c1.html' if host == 'capitaloneoffers.com' else 'store.html'
            body, kind = open(os.path.join(HERE, name), 'rb').read(), 'text/html; charset=utf-8'
        self.send_response(200)
        self.send_header('Content-Type', kind)
        self.send_header('Content-Length', str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def log_message(self, *a):
        pass

cert, key, port = sys.argv[1], sys.argv[2], int(sys.argv[3])
httpd = http.server.ThreadingHTTPServer(('127.0.0.1', port), H)
ctx = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
ctx.load_cert_chain(cert, key)
httpd.socket = ctx.wrap_socket(httpd.socket, server_side=True)
httpd.serve_forever()
