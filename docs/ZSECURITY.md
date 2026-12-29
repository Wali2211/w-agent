# ZSECURITY — zSecurity curriculum tools, authorized-scope integration

Checked **2026-12-29 (WAT)**. Built: `lib/zsecurity.js` (zero deps, wraps
`lib/security-agent.js`), tests in `zsecurity-tests/` (7 tests). Parent owns
`server.js`/`public`/`package.json`/`catalog.json` wiring (sketch at bottom);
nothing there was edited.

## What zSecurity is (Dec 2026 snapshot)

zSecurity (zsecurity.org, founder Zaid Sabih / Zaid Al-Quraishi) is a paid
ethical-hacking training business: 15 courses listed on its courses page,
plus the newer "Z Society" membership (AI hacking classes, live classes,
750+ video library spanning PC/server/website/network hacking, phishing,
bug bounty, OSINT, social engineering, Python for hackers, cloud, darkweb
& privacy). Flagship curricula and the tools they name:

| Curriculum | Named tools (from course tool lists) |
|---|---|
| Learn Ethical Hacking From Scratch | VMware, Kali Linux, Nmap, Bettercap, Wireshark, OWASP ZAP, Metasploit, Nexpose, SQLmap, Maltego, Veil, Crunch, Netdiscover, Zenmap, arpspoof, Evilgrade, Backdoor Factory, BeEF, Dirb, Knockpy, Netcat, Aircrack-ng suite (airmon/airodump/aireplay/aircrack) |
| Learn Network Hacking From Scratch (WiFi & Wired) | Kali lab, Wireshark, Zenmap, Netdiscover, Airodump-ng, Bettercap (MITM/DNS spoofing), Meterpreter/Metasploit |
| Website Hacking / Penetration Testing | Kali Linux, Weevely, THC-Hydra, Netcat, browser dev tools, Burp Suite, OWASP ZAP, Metasploit, BeEF, Dirb, Maltego, Knockpy |
| Learn Python & Ethical Hacking From Scratch | Python 2/3 programs: MAC changer, network scanner, ARP/DNS spoofers, packet sniffer, backdoor, keylogger, crawler, login guesser, vuln scanner (+ defensive ARP-spoof detector) |
| Social engineering / phishing / OSINT (library) | Category-level in public listings; standard tooling for the category is SET, Gophish, King Phisher (legacy), Evilginx — catalogued here as complementary, not claimed as zSecurity-named |
| Learn Cybersecurity From Scratch / CEH prep | "20+ industry-standard security tools", enterprise security labs (tool list not public in the listing) |

zSecurity's own stated rule — attacks only in their lab or against systems
they have permission to test — is exactly the boundary W Agent enforces in
code. **Course content is proprietary**: nothing was copied; only public
tool names/categories were catalogued, with each tool's own upstream
licence. No zSecurity/Z Society account, purchase, or download was made.

## Catalog (43 tools: 27 zSecurity-course, 16 complementary)

Risk = passive 13 / active 11 / intrusive 19. Automation =
dry-run-plan 11 / manual-only 14 / refused 18. Categories: lab-platform 3,
network-discovery 3, traffic-analysis 3, wireless 2, web 8, osint 5,
vulnerability 3, python-lab 1, exploitation 5, credential 4,
social-engineering 4, defence 2. Full table at the bottom (generated from
the registry so docs and code cannot drift).

Licence notes that matter for bundling: Nmap/Zenmap use the Nmap Public
Source License (GPLv2-based, OEM licence to embed); Wireshark/Dirb/
Aircrack-ng/sqlmap/John are GPL-2.0; Bettercap/Veil/Weevely GPL-3.0; Hydra
AGPL-3.0 (network-use clause); ZAP/Amass/Trivy Apache-2.0; Nuclei/ffuf/
Hashcat/Gophish MIT; Metasploit Framework BSD-3-Clause; Burp Suite,
Maltego, Nexpose, Shodan, VMware proprietary (free tiers exist for some
and change — Maltego's free edition was already flagged by reviewers as
gone). Kali's own infra is GPL-3.0 but packages vary and some are
non-free. Licences are a Dec 2026 snapshot — re-verify in the actual
package before redistribution.

## Integration design (`lib/zsecurity.js`)

```
listTools/installGuide ── read-only catalog + lab-VM install text (executes:false)
planTool(tool, {target, engagement, dryRun=true, approve, audit})
   ├─ intrusive/refused ─► SecurityError intrusive_refused (audited, no override)
   ├─ manual-only ───────► scope-check target if named, return checklist, argv:null
   └─ dry-run-plan ──────► security-agent.assertInScope (written authorization
                            + allowlist + expiry/window; wildcard/metadata refused)
                            → fixed argv array (no shell, no free-form flags)
                            → dryRun:false only delegates to security-agent.runScan
                              for nmap/nuclei/trivy/gitleaks (approval callback
                              required for active); others throw plan_only
```

- **Dry-run plans (11):** nmap, nuclei, trivy, gitleaks (scanner-backed,
  executable through security-agent with approval), OWASP ZAP quick-scan,
  Dirb, Nikto, Knockpy, Amass `-passive` only, tshark (loopback by
  default; non-loopback needs `ownNetworkAttested:true` + authorization
  record), Netdiscover (allowlisted **private/lab CIDR** only — a public
  range is refused even if allowlisted).
- **Manual-only (14):** Kali/VMware/VirtualBox, Zenmap, Kismet, Burp Suite,
  ffuf, Maltego, theHarvester, Shodan, Nexpose, OpenVAS, Python, Netcat.
  Named targets are still scope-checked so a plan never blesses an
  out-of-scope host.
- **Refused (18):** Bettercap, arpspoof, Aircrack-ng, sqlmap, Weevely,
  BeEF, Metasploit, Veil, Backdoor Factory, Evilgrade, Hydra, Hashcat,
  John, Crunch, SET, Gophish, King Phisher, Evilginx. Catalogued with
  defensive use ("recognise it, deploy the control") and install text for
  a lab VM, but `planTool` always throws — including for localhost, and
  including Gophish "awareness" sends (a real simulation needs written
  org + HR/legal authorization and is run by the org, not automated here).
- **Python course:** the defensive counterparts are the W Agent path
  (packet analyser, ARP-spoof detector, header/TLS checker); the
  spoofer/backdoor/keylogger exercises are refused.
- **Audit:** every plan, manual plan, refusal, plan-only execution attempt
  and install guide can be recorded to `security-agent.AuditLog`.
- **Learning path:** `learningPath()` re-orders the curriculum arc
  defensively — lab → discovery → traffic → web/OSINT → vuln/defence →
  recognition-only last.

## Parent wiring sketch (not done here)

```js
const zsec = require('./lib/zsecurity');
// register zsec.TOOL_DEFS: zsecurity_catalog/install_guide/plan/learning_path
// dispatch plan with the per-user engagement (authorization record + allowlist)
// and the UI approve callback; never accept engagement/allowlist from the model.
// package.json test glob += zsecurity-tests/*.test.js
// catalog.json candidates: the 11 dry-run-plan tools as gated entries;
// refused tools reference-only, never installable one-click entries.
```

## Verification

`node --test "zsecurity-tests/*.test.js"` — **7/7 pass**: registry
completeness/licences/unique ids/intrusive⇔refused invariant, install
guides (text-only, platform-checked), dry-run argv shapes (nmap/ZAP/
Amass-passive/Netdiscover-CIDR/tshark-loopback, manual Burp checklist),
scope refusals (out-of-scope/wildcard/metadata/no-auth/expired/public
Netdiscover range/unattested capture interface/injection-shaped iface),
intrusive refusal for 14 tools even in-scope (audited), execution gate
(plan-only throws; nmap needs approval, fake runner, out-of-scope never
runs), learning path + tool defs. No real scan, install, or download ran.

## Limits

- Research is public-listing/search based (zsecurity.org courses page,
  course tool lists on Udemy mirrors, licence comparisons checked
  Oct–Dec 2026). Paywalled curricula (Z Society, Cybersecurity From
  Scratch tool list) were not inspected; social-engineering tools are
  category-standard complementary entries, labelled as such.
- Licence strings are upstream-project snapshots; a few are marked
  "verify upstream" (BeEF, Knockpy, Crunch, arpspoof, Backdoor Factory,
  Evilgrade, King Phisher) where sources conflict or are stale.
- Plans are argv only: ZAP/Dirb/Nikto/Knockpy/Amass/tshark/Netdiscover
  execution is deliberately manual/CI in this version, not wired to a
  runner. Output parsing exists only for the 4 security-agent scanners.
- The scope gate proves an authorization *record* exists and the target
  is allowlisted; it cannot prove the record is genuine — that stays a
  human/process control, backed by approval + audit.

## Catalog table (generated from `lib/zsecurity.js`)

| Tool | Category | Licence | Risk | Automation | Source |
|---|---|---|---|---|---|
| Kali Linux | lab-platform | GPL-3.0 (Kali infra; packages vary, some non-free) | passive | manual-only | zsecurity-course |
| VMware Workstation/Fusion | lab-platform | Proprietary (Broadcom) | passive | manual-only | zsecurity-course |
| VirtualBox | lab-platform | GPL-2.0 (base) | passive | manual-only | complementary |
| Nmap | network-discovery | Nmap Public Source License (GPLv2-based; OEM licence to embed) | active | dry-run-plan | zsecurity-course |
| Zenmap (Nmap GUI) | network-discovery | Nmap Public Source License | active | manual-only | zsecurity-course |
| Netdiscover | network-discovery | GPL-2.0 | active | dry-run-plan | zsecurity-course |
| Wireshark / tshark | traffic-analysis | GPL-2.0 | passive | dry-run-plan | zsecurity-course |
| Bettercap | traffic-analysis | GPL-3.0 | intrusive | refused | zsecurity-course |
| arpspoof (dsniff) | traffic-analysis | BSD-style (dsniff; verify package) | intrusive | refused | zsecurity-course |
| Aircrack-ng suite | wireless | GPL-2.0 / BSD-3-Clause / OpenSSL (components) | intrusive | refused | zsecurity-course |
| Kismet | wireless | GPL-2.0 | passive | manual-only | complementary |
| Burp Suite | web | Proprietary (free Community; Professional paid) | active | manual-only | zsecurity-course |
| OWASP ZAP (ZAP by Checkmarx) | web | Apache-2.0 | active | dry-run-plan | zsecurity-course |
| Dirb | web | GPL-2.0 | active | dry-run-plan | zsecurity-course |
| ffuf | web | MIT | active | manual-only | complementary |
| Nikto | web | GPL-2.0 | active | dry-run-plan | complementary |
| sqlmap | web | GPL-2.0 (commercial embedding licence available) | intrusive | refused | zsecurity-course |
| Weevely | web | GPL-3.0 | intrusive | refused | zsecurity-course |
| BeEF | web | Apache-2.0 / component licences (verify upstream) | intrusive | refused | zsecurity-course |
| Maltego | osint | Proprietary (paid tiers; free tier changed over time — verify) | passive | manual-only | zsecurity-course |
| Knockpy | osint | GPL-3.0 (verify upstream) | passive | dry-run-plan | zsecurity-course |
| OWASP Amass | osint | Apache-2.0 | passive | dry-run-plan | complementary |
| theHarvester | osint | GPL-2.0 | passive | manual-only | complementary |
| Shodan | osint | Proprietary (API tiers) | passive | manual-only | complementary |
| Nexpose / InsightVM (Rapid7) | vulnerability | Proprietary | active | manual-only | zsecurity-course |
| Greenbone OpenVAS | vulnerability | GPL-2.0 (scanner) / AGPL-3.0 (manager/UI) | active | manual-only | complementary |
| Nuclei | vulnerability | MIT | active | dry-run-plan | complementary |
| Python 3 (+ requests/Scapy) | python-lab | PSF-2.0 (Python); Apache-2.0 (requests); GPL-2.0 (Scapy) | passive | manual-only | zsecurity-course |
| Metasploit Framework | exploitation | BSD-3-Clause (Framework; Pro proprietary) | intrusive | refused | zsecurity-course |
| Veil Framework | exploitation | GPL-3.0 | intrusive | refused | zsecurity-course |
| The Backdoor Factory | exploitation | BSD-style (verify upstream) | intrusive | refused | zsecurity-course |
| Evilgrade | exploitation | GPL (verify upstream) | intrusive | refused | zsecurity-course |
| Netcat | exploitation | BSD / GPL variants by implementation | intrusive | manual-only | zsecurity-course |
| THC-Hydra | credential | AGPL-3.0 | intrusive | refused | zsecurity-course |
| Hashcat | credential | MIT | intrusive | refused | complementary |
| John the Ripper | credential | GPL-2.0 | intrusive | refused | complementary |
| Crunch | credential | GPL-2.0 (verify package) | intrusive | refused | zsecurity-course |
| Social-Engineer Toolkit (SET) | social-engineering | BSD-3-Clause (TrustedSec) | intrusive | refused | zsecurity-course |
| Gophish | social-engineering | MIT | intrusive | refused | complementary |
| King Phisher | social-engineering | BSD-style (verify upstream); unmaintained/legacy | intrusive | refused | complementary |
| Evilginx | social-engineering | BSD-3-Clause (core; Pro commercial) | intrusive | refused | complementary |
| Trivy | defence | Apache-2.0 | passive | dry-run-plan | complementary |
| Gitleaks | defence | MIT | passive | dry-run-plan | complementary |
