# IP rotation benchmark

How often does your IP repeat? Mobile operators often hand out the same IP again. This benchmark calls your **IP change link**, reads the exit IP through your **SOCKS5** proxy until it changes, and repeats that for 10, 50, 100 or 500 rotations, or without a limit. At the end you get how many IPs were repeats and how long each change took.

The same code runs the online test at [cloud-routers.com/rotation-test](https://cloud-routers.com/rotation-test).

## Run it

You need [Node.js](https://nodejs.org/) 20 or newer and `curl` (built into Windows 10 and later, macOS and most Linux systems).

```bash
npx @cloudrouters/ip-rotation-benchmark --socks5 login:password@host:port --link "https://example.com/your-ip-change-link" --rotations 100
```

`--rotations` is `10`, `50`, `100`, `500` or `no-limit`. A field you leave out is asked for, so the password and the link do not have to go into your shell history. Ctrl+C stops the test without a result.

The output shows the SOCKS5 password and the link masked, one line per rotation, and at the end the result:

```
IP rotation benchmark 1.2.0
SOCKS5:    socks5h://login:***@203.0.113.9:1080
Link:      https://example.com/…ink
Rotations: 100

Rotation  IP                                         Change time  Time
   Start  203.0.113.42                                       N/A  14:02:00
       1  203.0.113.77                                    34.4 s  14:02:34
       2  203.0.113.42     Same IP as before test         41.0 s  14:03:15
       3  N/A              No new IP within 5 min      5 min 6 s  14:08:21
...

4% of new IPs were repeats: 4 of 99.
Unique IPs      96
Avg. IP change  38.6 s
Total time      1 h 4 min
...
```

Exit codes: `0` the test finished, `1` it stopped (the reason is printed), `2` a wrong argument, `130` Ctrl+C.

## What one rotation does

1. Calls the IP change link with `GET`. Redirects are not followed.
2. Reads the IP only after the link answered:
   - **2xx**: reads the exit IP through SOCKS5 again and again, with no pause, until it differs from the previous one, for up to 5 minutes after the answer. A failed read is retried after 0.25 s, then 0.5, 1 and up to 2 s.
   - **an `error` of `same_ip` or `ip_not_changed`** in the JSON answer: one read at once.
   - **504 with the `error` `change_timeout`**: the change is still running, so the link is called again in the same rotation, for up to 16 minutes from the first call.
   - **401, 403, 404, 410 or a redirect**: the test stops; nothing is recorded.
   - **a failure that may pass** (no network to the link, 429, 409 `change_in_progress`, 502, 503, 504 `change_not_started` and other 5xx): the link is called again in the same rotation after 0.25 s, then 0.5, 1 and up to 2 s, for up to 5 minutes from the first failure. A 504 `change_timeout` in between starts the 5 minutes again. When the link still fails after 5 minutes, the rotation fails and the test stops. The wait counts in the time of the rotation.
   - **any other answer** (other 4xx; `no_unique_ip`, `ip_unverified`, `history_unavailable`, `change_interrupted`, `change_failed`, which come after a real change or with an unknown result, so a new call would change the IP again; a `change_timeout` after 16 minutes): a failed rotation with the HTTP code; no IP is read.
3. Records the outcome:
   - **new IP**: an IP not seen in this test before;
   - **repeat** ("Same IP as rotation N"): an IP seen before, the start IP included;
   - **failed**: no new IP within 5 minutes, the link failed or could not be reached, or no read through SOCKS5 succeeded.

The test stops when the link keeps failing or cannot be reached for 5 minutes, after three failed rotations of the same kind in a row (the link gives an answer that is not retried, SOCKS5 does not answer), and when the very first rotation brings no new IP within 5 minutes: then the link most likely does not change the IP at all.

The exit IP is read from `api.ipify.org`, `ipv4.icanhazip.com` and `2ip.io`. The test keeps to the service that answered and moves to the next one when it fails. An answer counts only if it is an IPv4 address that can be an exit IP (not a private, loopback or carrier-NAT address).

## How the result is counted

| Metric | Meaning |
|---|---|
| Total requests | Rotations done |
| Successful rotations | Rotations that brought an IP different from the previous one, new or repeated |
| Unique IP addresses | Different IPs seen, the start IP included |
| Repeated IPs, share | Repeats, and repeats among successful rotations |
| Avg. IP change, P50…P99 | Time from the first call of the link to the new IP, over successful rotations (nearest-rank percentiles) |
| Max new IPs per hour | Successful rotations per hour of test time |
| Repeated IPs table | Each IP seen more than once, with the rotations it was seen at; most seen first |

## Use it as a library

```ts
import { createNodeIo, runTest, summarize, type RotationRecord } from "@cloudrouters/ip-rotation-benchmark";

const io = createNodeIo({ socks5Url: "socks5h://login:password@203.0.113.9:1080", userAgent: "my-app/1.0" });
const records: RotationRecord[] = [];
let startIp = "";
const t0 = io.now();

for await (const event of runTest({ linkUrl: "https://example.com/your-ip-change-link", rotations: 10 }, io)) {
  if (event.type === "start") startIp = event.ip;
  if (event.type === "rotation") records.push(event.record);
  if (event.type === "stopped") console.log("stopped:", event.reason);
}
console.log(summarize(records, io.now() - t0, startIp));
```

- `runTest(options, io, signal?)` is an async generator of events: `start`, `rotation`, `stopped`, `finished`. It starts the next rotation only when you ask for the next event, so to pause, stop asking: the rotation in flight finishes and is recorded. To continue later, call `runTest` again with `options.history` (`startIp` and the records so far). An `AbortSignal` interrupts the test at once.
- `summarize(records, activeMs, startIp)` is a pure function that gives every metric above. Pass the test time without pauses as `activeMs`.
- `io` is everything the test does outside itself: `changeIp`, `readIp`, `now` (monotonic), `wallNow` and `sleep`. `createNodeIo` runs `curl`; the SOCKS5 password and the link go to `curl` through stdin, never through its arguments. Give `runTest` your own `io` to run the test elsewhere or to test your code without a network. A link answer of `createNodeIo` also carries `remoteIp`, the address `curl` connected to: a caller that pins the link host with `linkExtraArgs: ["--resolve", "host:port:ip"]` can check that the call went where it was pinned.

## Develop

```bash
npm install
npm test          # Vitest
npm run typecheck
npm run lint
npm start -- --help
```

## License

MIT
