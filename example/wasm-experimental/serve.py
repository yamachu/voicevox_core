"""サンプルを配信するHTTPサーバー。

`--cross-origin-isolated`を付けるとCOOP/COEPヘッダーを付与し、ページを`crossOriginIsolated`にする。
スレッド対応版でマルチスレッド推論をする場合に必要。
"""

import argparse
import functools
import http.server
from pathlib import Path


class Handler(http.server.SimpleHTTPRequestHandler):
    cross_origin_isolated = False

    def end_headers(self) -> None:
        if self.cross_origin_isolated:
            self.send_header("Cross-Origin-Opener-Policy", "same-origin")
            self.send_header("Cross-Origin-Embedder-Policy", "require-corp")
        super().end_headers()


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("--port", type=int, default=8000)
    parser.add_argument("--cross-origin-isolated", action="store_true")
    args = parser.parse_args()

    Handler.cross_origin_isolated = args.cross_origin_isolated
    handler = functools.partial(Handler, directory=Path(__file__).parent)
    with http.server.ThreadingHTTPServer(("127.0.0.1", args.port), handler) as server:
        print(f"Serving on http://127.0.0.1:{args.port}/")
        server.serve_forever()


if __name__ == "__main__":
    main()
