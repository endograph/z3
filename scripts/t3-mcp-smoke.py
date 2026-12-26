#!/usr/bin/env python3
"""Exercise a built server using only a temporary T3 home and loopback port."""
import datetime
import json
import os
from pathlib import Path
import socket
import subprocess
import sys
import tempfile
import time
import urllib.error
import urllib.request
import uuid


# Effect RPC over the server's websocket, JSON serialization. Node ships a
# WebSocket client; Python's standard library does not.
DISPATCH_JS = r"""
const [url, payload] = process.argv.slice(1);
const ws = new WebSocket(url);
const fail = (message) => { console.error(message); process.exit(1); };
setTimeout(() => fail('dispatch timed out'), 20000);
ws.onerror = () => fail('websocket error');
ws.onopen = () => ws.send(JSON.stringify({ _tag: 'Request', id: '1', tag: 'orchestration.dispatchCommand',
  payload: JSON.parse(payload), headers: [] }));
ws.onmessage = (event) => {
  for (const message of [JSON.parse(event.data)].flat()) {
    if (message._tag === 'Ping') ws.send(JSON.stringify({ _tag: 'Pong' }));
    if (message._tag === 'Defect') fail(JSON.stringify(message));
    if (message._tag !== 'Exit' || message.requestId !== '1') continue;
    if (message.exit._tag !== 'Success') fail(JSON.stringify(message.exit));
    process.exit(0);
  }
};
"""


def dispatch(node, url, command):
    result = subprocess.run([node, '-e', DISPATCH_JS, url, json.dumps(command)],
                            capture_output=True, text=True, timeout=30)
    if result.returncode != 0:
        raise RuntimeError(f'Smoke setup {command["type"]} failed: {result.stderr.strip()}')


def smoke(node, runtime, patches):
    with tempfile.TemporaryDirectory(prefix='t3-mcp-smoke-') as directory:
        home = Path(directory)
        env = {k: v for k, v in os.environ.items() if not k.startswith(('T3CODE_', 'VITE_'))}
        env['T3CODE_HOME'] = str(home)
        command = [node, str(Path(runtime) / 'bin.mjs')]
        with socket.socket() as listener:
            listener.bind(('127.0.0.1', 0))
            port = listener.getsockname()[1]
        base = f'http://127.0.0.1:{port}'
        log = (home / 'server.log').open('w+')
        process = subprocess.Popen(command + ['serve', '--base-dir', str(home), '--host', '127.0.0.1',
                                              '--port', str(port), '--no-browser'],
                                   cwd=home, env=env, stdout=log, stderr=log)
        try:
            def request(path, payload=None, headers=None, method=None):
                req = urllib.request.Request(base + path,
                    data=None if payload is None else json.dumps(payload).encode(),
                    headers={'Content-Type': 'application/json', **(headers or {})}, method=method)
                try:
                    with urllib.request.urlopen(req, timeout=10) as response:
                        return response.status, response.read().decode(), dict(response.headers)
                except urllib.error.HTTPError as error:
                    return error.code, error.read().decode(), dict(error.headers)

            def server_log():
                log.flush()
                log.seek(0)
                return '\n'.join(log.read().splitlines()[-30:])

            # Generous: a loaded fox has taken over 90s to start the server.
            deadline = time.monotonic() + 180
            while True:
                if process.poll() is not None:
                    raise RuntimeError('Test server exited before becoming ready:\n' + server_log())
                try:
                    status, body, _ = request('/')
                    if status == 200 and '<html' in body.lower():
                        break
                except (OSError, urllib.error.URLError):
                    pass
                if time.monotonic() > deadline:
                    raise RuntimeError('Test server failed to serve the published client:\n' + server_log())
                time.sleep(0.25)
            issued = json.loads(subprocess.check_output(command + ['auth', 'session', 'issue', '--base-dir', str(home),
                '--label', 'foxnet-build-smoke', '--ttl', '5m', '--json'], env=env, text=True, stderr=subprocess.DEVNULL))
            auth = {'Authorization': 'Bearer ' + issued['token']}
            project, thread = str(uuid.uuid4()), str(uuid.uuid4())
            status, body, _ = request('/api/projects/mutate', dict(type='project.create', commandId=str(uuid.uuid4()),
                projectId=project, title='Build smoke', workspaceRoot=str(home)), auth)
            if status != 200:
                raise RuntimeError(f'Smoke setup project.create: HTTP {status}: {body}')
            # Orchestration v2 accepts thread commands only over the RPC websocket.
            status, body, _ = request('/api/auth/websocket-ticket', {}, auth, method='POST')
            if status != 200:
                raise RuntimeError(f'Smoke setup websocket ticket: HTTP {status}: {body}')
            ws_url = f'ws://127.0.0.1:{port}/ws?orchestrationProtocol=2&wsTicket={json.loads(body)["ticket"]}'
            dispatch(node, ws_url, dict(type='thread.create', commandId=str(uuid.uuid4()), threadId=thread,
                projectId=project, title='External MCP smoke', modelSelection={'instanceId': 'codex', 'model': 'gpt-5'},
                runtimeMode='full-access', interactionMode='default', branch=None, worktreePath=None,
                createdBy='user', creationSource='server'))
            headers = {**auth, 'X-T3-Thread-Id': thread, 'Accept': 'application/json, text/event-stream'}
            initialize = dict(jsonrpc='2.0', id=1, method='initialize', params={
                'protocolVersion': '2025-06-18', 'capabilities': {},
                'clientInfo': {'name': 'foxnet-build-smoke', 'version': '1'}})

            def result(body):
                if body.startswith('event:') or body.startswith('data:'):
                    values = [json.loads(line[5:].strip()) for line in body.splitlines() if line.startswith('data:')]
                    return next(value for value in values if 'result' in value)
                return json.loads(body)

            status, body, response_headers = request('/mcp', initialize, headers)
            if status != 200 or 'result' not in result(body):
                raise RuntimeError(f'MCP initialization failed: HTTP {status}: {body}')
            for key, value in response_headers.items():
                if key.lower() == 'mcp-session-id':
                    headers['Mcp-Session-Id'] = value
            if 'Mcp-Session-Id' not in headers:
                raise RuntimeError('MCP initialization did not issue a session ID')
            headers['Mcp-Protocol-Version'] = result(body)['result']['protocolVersion']
            status, _, _ = request('/mcp', dict(jsonrpc='2.0', method='notifications/initialized'), headers)
            if status not in (200, 202, 204):
                raise RuntimeError(f'MCP initialized notification failed: HTTP {status}')
            status, body, _ = request('/mcp', dict(jsonrpc='2.0', id=2, method='tools/list', params={}), headers)
            if status != 200 or not result(body).get('result', {}).get('tools'):
                raise RuntimeError(f'MCP tools/list failed: HTTP {status}: {body}')
            if 'thread-messages' in patches:
                # Direct assistant delivery is independent of provider turns, and retry-safe.
                for request_id in (3, 4):
                    status, body, _ = request('/mcp', dict(jsonrpc='2.0', id=request_id, method='tools/call', params={
                        'name': 'thread_post_message', 'arguments': {'text': 'Direct Chief smoke', 'deliveryId': 'smoke-1'},
                    }), headers)
                    if status != 200 or result(body).get('result', {}).get('isError'):
                        raise RuntimeError(f'Direct message failed: HTTP {status}: {body}')
                status, body, _ = request(f'/api/orchestration/threads/{thread}',
                                          headers={**auth, 'x-t3-orchestration-protocol': '2'})
                if status != 200:
                    raise RuntimeError(f'Reading the smoke thread failed: HTTP {status}: {body}')
                projection = json.loads(body)['projection']
                messages = [(m['role'], m['text'], m['runId'], m['streaming']) for m in projection['messages']]
                if messages != [('assistant', 'Direct Chief smoke', None, False)]:
                    raise RuntimeError(f'Direct message retry created unexpected transcript: {messages!r}')
                items = [(i['type'], i['status']) for i in projection['turnItems'] if i['type'] == 'assistant_message']
                if items != [('assistant_message', 'completed')] or projection['runs']:
                    raise RuntimeError(f'Direct delivery is not one completed transcript item without a run: {items!r}')
            for overrides in ({'Authorization': 'Bearer invalid'}, {'X-T3-Thread-Id': 'missing-thread'}):
                status, _, _ = request('/mcp', initialize, {**headers, **overrides})
                if status not in (401, 403):
                    raise RuntimeError(f'Invalid MCP credential/thread accepted: HTTP {status}')
            status, _, _ = request('/mcp', initialize, {k: v for k, v in headers.items() if k != 'X-T3-Thread-Id'})
            if status not in (401, 403):
                raise RuntimeError('Environment token accepted without thread selection')
            subprocess.run(command + ['auth', 'session', 'revoke', issued['sessionId'], '--base-dir', str(home)],
                           env=env, check=True, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
            status, _, _ = request('/mcp', initialize, headers)
            if status not in (401, 403):
                raise RuntimeError('Revoked MCP credential accepted')
            print('t3-mcp: isolated smoke passed (client assets, HTTP auth, MCP tools, rejected invalid/missing/revoked access)')
        except Exception:
            # Logs stay private and outside foxnet; never print bootstrap URLs.
            raise
        finally:
            process.terminate()
            try:
                process.wait(timeout=10)
            except subprocess.TimeoutExpired:
                process.kill()
                process.wait()
            log.close()


if __name__ == '__main__':
    smoke(sys.argv[1], sys.argv[2], set(filter(None, sys.argv[3].split(','))) if len(sys.argv) > 3 else set())
