# Serves the PerkIt folder over HTTPS so headless Chrome can open the fake Amex page at the real
# Amex address (the Amex adapter checks the host name). Usage, from the PerkIt folder:
#   openssl req -x509 -newkey rsa:2048 -nodes -keyout /tmp/k.pem -out /tmp/c.pem -days 1 -subj /CN=test
#   python3 -I dev/tests/amexfast/serve.py /tmp/c.pem /tmp/k.pem 8443
# then open https://global.americanexpress.com/offers/eligible?m=ok&opaqueAccountId=TOK1TOK1TOK1ABC with
#   --host-resolver-rules="MAP global.americanexpress.com:443 127.0.0.1:8443" --ignore-certificate-errors
import http.server, os, ssl, sys

ROOT = os.getcwd()
PAGE = os.path.join(ROOT, 'dev/tests/amexfast/page.html')

class H(http.server.SimpleHTTPRequestHandler):
    def __init__(self, *a, **k):
        super().__init__(*a, directory=ROOT, **k)

    def translate_path(self, path):
        if path.split('?')[0] in ('/offers/eligible', '/offers'):
            return PAGE
        return super().translate_path(path)

    extensions_map = {**http.server.SimpleHTTPRequestHandler.extensions_map, '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8'}

    def log_message(self, *a):
        pass

cert, key, port = sys.argv[1], sys.argv[2], int(sys.argv[3])
httpd = http.server.ThreadingHTTPServer(('127.0.0.1', port), H)
ctx = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
ctx.load_cert_chain(cert, key)
httpd.socket = ctx.wrap_socket(httpd.socket, server_side=True)
httpd.serve_forever()
