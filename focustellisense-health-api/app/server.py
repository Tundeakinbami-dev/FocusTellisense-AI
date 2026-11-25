import argparse
import asyncio
from collections.abc import Callable
from http import HTTPStatus
import os
from typing import Any
from urllib.parse import unquote
import h11


def _parse_target(target: bytes) -> tuple[bytes, bytes]:
    raw_path, _, query = target.partition(b"?")
    return raw_path, query


def _has_header(headers: list[tuple[bytes, bytes]], name: bytes) -> bool:
    target = name.lower()
    return any(k.lower() == target for k, _ in headers)


async def _handle_h11_connection(
    asgi_app: Any,
    reader: asyncio.StreamReader,
    writer: asyncio.StreamWriter,
    server_addr: tuple[str, int],
) -> None:
    conn = h11.Connection(h11.SERVER)
    peer = writer.get_extra_info("peername")
    client_addr = (str(peer[0]), int(peer[1])) if isinstance(peer, tuple) and len(peer) >= 2 else None

    try:
        while True:
            request_event: h11.Request | None = None
            body_chunks: list[bytes] = []
            eof_reached = False

            while True:
                event = conn.next_event()
                if event is h11.NEED_DATA:
                    data = await reader.read(65536)
                    if not data:
                        eof_reached = True
                        conn.receive_data(b"")
                        break
                    conn.receive_data(data)
                    continue

                if isinstance(event, h11.Request):
                    request_event = event
                elif isinstance(event, h11.Data):
                    body_chunks.append(bytes(event.data))
                elif isinstance(event, h11.EndOfMessage):
                    break
                elif isinstance(event, h11.ConnectionClosed):
                    eof_reached = True
                    break

            if request_event is None or eof_reached:
                break

            raw_path, query_string = _parse_target(bytes(request_event.target))
            scope = {
                "type": "http",
                "asgi": {"version": "3.0", "spec_version": "2.3"},
                "http_version": bytes(request_event.http_version).decode("ascii"),
                "method": bytes(request_event.method).decode("ascii"),
                "scheme": "http",
                "path": unquote(raw_path.decode("latin-1")),
                "raw_path": raw_path,
                "query_string": query_string,
                "root_path": "",
                "headers": [(bytes(k).lower(), bytes(v)) for k, v in request_event.headers],
                "client": client_addr,
                "server": server_addr,
            }

            request_body = b"".join(body_chunks)
            body_sent = False
            response_started = False
            response_finished = False

            async def receive() -> dict[str, Any]:
                nonlocal body_sent
                if not body_sent:
                    body_sent = True
                    return {"type": "http.request", "body": request_body, "more_body": False}
                return {"type": "http.disconnect"}

            async def send(message: dict[str, Any]) -> None:
                nonlocal response_started, response_finished
                msg_type = message["type"]
                if msg_type == "http.response.start":
                    response_started = True
                    status_code = int(message["status"])
                    raw_headers = [
                        (bytes(k), bytes(v)) for k, v in message.get("headers", [])
                    ]
                    if not _has_header(raw_headers, b"content-length") and not _has_header(
                        raw_headers, b"transfer-encoding"
                    ):
                        raw_headers.append((b"connection", b"close"))
                    try:
                        reason = HTTPStatus(status_code).phrase.encode("ascii")
                    except ValueError:
                        reason = b""
                    out = conn.send(
                        h11.Response(status_code=status_code, headers=raw_headers, reason=reason)
                    )
                    writer.write(out)
                    await writer.drain()
                elif msg_type == "http.response.body":
                    chunk = bytes(message.get("body", b""))
                    more_body = bool(message.get("more_body", False))
                    if chunk:
                        writer.write(conn.send(h11.Data(data=chunk)))
                    if not more_body:
                        response_finished = True
                        writer.write(conn.send(h11.EndOfMessage()))
                    await writer.drain()

            await asgi_app(scope, receive, send)

            if not response_started:
                writer.write(
                    conn.send(
                        h11.Response(status_code=500, headers=[(b"connection", b"close")])
                    )
                )
                writer.write(conn.send(h11.EndOfMessage()))
                await writer.drain()
                break

            if not response_finished:
                writer.write(conn.send(h11.EndOfMessage()))
                await writer.drain()

            if conn.our_state is h11.DONE and conn.their_state is h11.DONE:
                conn.start_next_cycle()
            else:
                break
    except (h11.RemoteProtocolError, ConnectionResetError, BrokenPipeError):
        pass
    finally:
        try:
            writer.close()
            await writer.wait_closed()
        except Exception:
            pass


async def start_h11_asgi_server(
    asgi_app: Any,
    host: str,
    port: int,
    on_bound: Callable[[int], None] | None = None,
) -> asyncio.Server:
    """Starts an asyncio + h11 ASGI 3.0 HTTP/1.1 server bound to host:port."""
    bound_port = port

    async def client_cb(reader: asyncio.StreamReader, writer: asyncio.StreamWriter) -> None:
        await _handle_h11_connection(asgi_app, reader, writer, (host, bound_port))

    server = await asyncio.start_server(client_cb, host=host, port=port)
    sockets = server.sockets or []
    if sockets:
        sockname = sockets[0].getsockname()
        if isinstance(sockname, tuple) and len(sockname) >= 2:
            bound_port = int(sockname[1])
    if on_bound is not None:
        on_bound(bound_port)
    return server


async def _run_h11_forever(asgi_app: Any, host: str, port: int) -> None:
    server = await start_h11_asgi_server(asgi_app, host, port)
    async with server:
        await server.serve_forever()


def main() -> None:
    parser = argparse.ArgumentParser(description="Run FocusTellisense Health AI API.")
    parser.add_argument("--host", default=os.getenv("HOST", "127.0.0.1"))
    parser.add_argument("--port", type=int, default=int(os.getenv("PORT", "8000")))
    args = parser.parse_args()

    try:
        import uvicorn

        uvicorn.run("app.main:app", host=args.host, port=args.port, log_level="info")
    except ImportError:
        from app.main import app

        try:
            asyncio.run(_run_h11_forever(app, args.host, args.port))
        except KeyboardInterrupt:
            pass


if __name__ == "__main__":
    main()
