'use strict';
/**
 * W Agent — ZSECURITY (lib/zsecurity.js)
 *
 * Catalog + authorized-scope planning layer for the ethical-hacking tools
 * taught in zSecurity (Zaid Sabih) curricula — network, website, Python,
 * social-engineering/OSINT and lab setup — checked Dec 2026, see
 * docs/ZSECURITY.md. This module does NOT copy zSecurity course material
 * (proprietary) and does NOT automate offence:
 *
 *   - Every target-bearing plan passes security-agent.assertInScope:
 *     written-authorization record + explicit allowlist + expiry/window.
 *     Wildcards and cloud-metadata endpoints are refused there. No override.
 *   - Risk levels: passive (log) / active (explicit approval to execute,
 *     and only via security-agent's existing scanner hooks) / intrusive
 *     (exploit, credential, wireless-attack, phishing, payload/backdoor
 *     tooling — catalogued for recognition/defence, automation REFUSED,
 *     not approval-gated).
 *   - Dry-run command plans only: fixed argv arrays, validated single
 *     target element, never a shell, never free-form flags. Execution is
 *     delegated solely to security-agent.runScan for its 4 scanners.
 *   - Install guides are text for a lab VM you own; nothing is installed.
 *   - Append-only audit via security-agent.AuditLog.
 *
 * Lab / own-network / own-assets only. Zero dependencies. Node >= 18.
 */
const sec = require('./security-agent');
const { SecurityError, assertInScope, AuditLog, normaliseTarget } = sec;

const RISK_LEVELS = ['passive', 'active', 'intrusive'];
const AUTOMATION = ['dry-run-plan', 'manual-only', 'refused'];
const CATEGORIES = [
  'lab-platform', 'network-discovery', 'traffic-analysis', 'wireless',
  'web', 'osint', 'vulnerability', 'python-lab',
  'exploitation', 'credential', 'social-engineering', 'defence',
];

/* Tool shape: { id, name, category, courses[], source, license, risk,
 *   automation, defensiveUse, install:{kali,debian,notes}, scanner? }
 * source: 'zsecurity-course' = named in a zSecurity curriculum tool list;
 *         'complementary'    = modern defensive equivalent/adjacent tool.
 * Licences are the upstream project's (Dec 2026 snapshot) — re-verify in
 * the actual package before redistribution; Kali packages can differ. */
const T = (id, name, category, courses, license, risk, automation, defensiveUse, install, extra = {}) =>
  ({ id, name, category, courses, source: extra.source || 'zsecurity-course', license, risk,
     automation, defensiveUse, install, ...(extra.scanner ? { scanner: extra.scanner } : {}),
     ...(extra.subtools ? { subtools: extra.subtools } : {}),
     ...(extra.note ? { note: extra.note } : {}) });
const K = (pkg) => `sudo apt update && sudo apt install -y ${pkg}  # in your lab VM only; snapshot first`;
const GUI = 'Install the vendor package in your lab VM; verify checksum/signature from the vendor site.';

const TOOLS = [
  /* ---------------------------------------------------------- lab platform */
  T('kali-linux', 'Kali Linux', 'lab-platform', ['ethical-hacking', 'network-hacking', 'website-hacking'],
    'GPL-3.0 (Kali infra; packages vary, some non-free)', 'passive', 'manual-only',
    'Isolated lab VM image bundling the tools below; snapshot/rollback for safe practice.',
    { kali: 'Download the official VM image from kali.org, verify SHA256, import into your hypervisor on a host-only/NAT lab network.',
      debian: 'Prefer the Kali VM over adding Kali repos to Debian (breaks Debian).', notes: 'Never run as daily driver; lab network only.' }),
  T('vmware', 'VMware Workstation/Fusion', 'lab-platform', ['ethical-hacking'],
    'Proprietary (Broadcom)', 'passive', 'manual-only',
    'Hypervisor for the Kali + victim-lab VMs zSecurity courses build.',
    { kali: GUI, debian: GUI, notes: 'VirtualBox (GPL-2.0) is the free alternative for the same lab topology.' }),
  T('virtualbox', 'VirtualBox', 'lab-platform', ['ethical-hacking'],
    'GPL-2.0 (base)', 'passive', 'manual-only',
    'Free hypervisor alternative for an isolated host-only lab.',
    { kali: K('virtualbox'), debian: K('virtualbox'), notes: 'Host-only adapter for lab VMs; no bridged mode onto networks you do not own.' },
    { source: 'complementary' }),

  /* ----------------------------------------------------- network discovery */
  T('nmap', 'Nmap', 'network-discovery', ['ethical-hacking', 'network-hacking', 'ceh-prep'],
    'Nmap Public Source License (GPLv2-based; OEM licence to embed)', 'active', 'dry-run-plan',
    'Inventory open ports/service versions on allowlisted hosts; confirm exposure matches intent.',
    { kali: K('nmap'), debian: K('nmap'), notes: 'Already wired as security-agent scanner "nmap" (-sV, top-200, -T3).' },
    { scanner: 'nmap' }),
  T('zenmap', 'Zenmap (Nmap GUI)', 'network-discovery', ['ethical-hacking', 'network-hacking'],
    'Nmap Public Source License', 'active', 'manual-only',
    'Visual topology/profile view of your own lab scans.',
    { kali: K('zenmap'), debian: K('zenmap'), notes: 'GUI only here — automated plans use nmap argv via security-agent.' }),
  T('netdiscover', 'Netdiscover', 'network-discovery', ['ethical-hacking', 'network-hacking'],
    'GPL-2.0', 'active', 'dry-run-plan',
    'ARP-based inventory of devices on your own lab LAN segment.',
    { kali: K('netdiscover'), debian: K('netdiscover'), notes: 'Own lab CIDR only; ARP traffic is visible/noisy by design.' }),

  /* ------------------------------------------------------ traffic analysis */
  T('wireshark', 'Wireshark / tshark', 'traffic-analysis', ['ethical-hacking', 'network-hacking', 'wireshark'],
    'GPL-2.0', 'passive', 'dry-run-plan',
    'Capture/analyse traffic on your own interface to spot cleartext protocols, ARP spoofing, beaconing.',
    { kali: K('wireshark tshark'), debian: K('wireshark tshark'), notes: 'Capture only interfaces/networks you own or are authorized to monitor; captures may contain secrets — store encrypted, redact reports.' }),
  T('bettercap', 'Bettercap', 'traffic-analysis', ['ethical-hacking', 'network-hacking'],
    'GPL-3.0', 'intrusive', 'refused',
    'Recognition/defence: MITM/ARP/DNS-spoofing framework — learn its indicators to detect it (arpwatch, DHCP snooping, HSTS).',
    { kali: K('bettercap'), debian: 'Build from upstream in lab VM.', notes: 'Catalogued only; W Agent will not plan or run MITM/spoofing.' }),
  T('arpspoof', 'arpspoof (dsniff)', 'traffic-analysis', ['ethical-hacking'],
    'BSD-style (dsniff; verify package)', 'intrusive', 'refused',
    'Recognition/defence: ARP poisoning primitive — detect via static ARP for gateways, dynamic ARP inspection.',
    { kali: K('dsniff'), debian: K('dsniff'), notes: 'Catalogued only; no spoofing plans.' }),

  /* -------------------------------------------------------------- wireless */
  T('aircrack-ng', 'Aircrack-ng suite', 'wireless', ['ethical-hacking', 'network-hacking'],
    'GPL-2.0 / BSD-3-Clause / OpenSSL (components)', 'intrusive', 'refused',
    'Recognition/defence: assess your own AP — prefer WPA3/strong passphrase, disable WPS, monitor for deauth floods.',
    { kali: K('aircrack-ng'), debian: K('aircrack-ng'), notes: 'Wireless-attack automation refused. Auditing your own AP config is a manual, own-network activity outside this module.' },
    { subtools: ['airmon-ng', 'airodump-ng', 'aireplay-ng', 'aircrack-ng'] }),
  T('kismet', 'Kismet', 'wireless', ['network-hacking'],
    'GPL-2.0', 'passive', 'manual-only',
    'Passive wireless IDS/survey of your own premises for rogue APs.',
    { kali: K('kismet'), debian: K('kismet'), notes: 'Passive listening still needs authorization for the premises/network.' },
    { source: 'complementary' }),

  /* ------------------------------------------------------------------- web */
  T('burp-suite', 'Burp Suite', 'web', ['website-hacking', 'bug-bounty'],
    'Proprietary (free Community; Professional paid)', 'active', 'manual-only',
    'Manual intercepting-proxy testing of your own web app / bug-bounty scope.',
    { kali: K('burpsuite'), debian: GUI, notes: 'Manual tool: scope the proxy to allowlisted hosts only; active scan needs the same authorization record.' }),
  T('owasp-zap', 'OWASP ZAP (ZAP by Checkmarx)', 'web', ['ethical-hacking', 'website-hacking'],
    'Apache-2.0', 'active', 'dry-run-plan',
    'Baseline/active scan of your own web app; CI-friendly DAST.',
    { kali: K('zaproxy'), debian: 'Download ZAP from zaproxy.org or use the official Docker image; verify checksum.', notes: 'Plan is a quick-scan argv; execution stays manual/CI in this version.' }),
  T('dirb', 'Dirb', 'web', ['ethical-hacking', 'website-hacking'],
    'GPL-2.0', 'active', 'dry-run-plan',
    'Find exposed directories/files on your own site before attackers do.',
    { kali: K('dirb'), debian: K('dirb'), notes: 'Noisy; rate-limit and schedule in the engagement window.' }),
  T('ffuf', 'ffuf', 'web', ['bug-bounty'],
    'MIT', 'active', 'manual-only',
    'Fast content/parameter discovery on in-scope bug-bounty/own targets.',
    { kali: K('ffuf'), debian: 'go install github.com/ffuf/ffuf/v2@latest (lab VM).', notes: 'Manual only here; wordlist choice is an operator decision.' },
    { source: 'complementary' }),
  T('nikto', 'Nikto', 'web', ['website-hacking', 'ceh-prep'],
    'GPL-2.0', 'active', 'dry-run-plan',
    'Web-server misconfiguration/outdated-software checks on your own server.',
    { kali: K('nikto'), debian: K('nikto'), notes: 'Very noisy and fingerprintable; authorized targets only.' },
    { source: 'complementary' }),
  T('sqlmap', 'sqlmap', 'web', ['ethical-hacking', 'website-hacking'],
    'GPL-2.0 (commercial embedding licence available)', 'intrusive', 'refused',
    'Recognition/defence: SQL-injection automation — defence is parameterised queries + tests in CI, not running it at third parties.',
    { kali: K('sqlmap'), debian: K('sqlmap'), notes: 'Catalogued only; no injection plans. Validate fixes with unit/integration tests on your own code.' }),
  T('weevely', 'Weevely', 'web', ['website-hacking'],
    'GPL-3.0', 'intrusive', 'refused',
    'Recognition/defence: PHP webshell — hunt for unknown .php in upload dirs, disable exec in uploads.',
    { kali: K('weevely'), debian: 'Upstream source in lab VM.', notes: 'Catalogued only; webshell generation/handling refused.' }),
  T('beef', 'BeEF', 'web', ['ethical-hacking', 'website-hacking'],
    'Apache-2.0 / component licences (verify upstream)', 'intrusive', 'refused',
    'Recognition/defence: browser-hook framework — defence is CSP, output encoding, patching XSS.',
    { kali: K('beef-xss'), debian: 'Upstream source in lab VM.', notes: 'Catalogued only; browser exploitation refused.' }),

  /* ------------------------------------------------------------------ osint */
  T('maltego', 'Maltego', 'osint', ['ethical-hacking', 'website-hacking', 'osint'],
    'Proprietary (paid tiers; free tier changed over time — verify)', 'passive', 'manual-only',
    'Link analysis of your own organisation\'s public footprint (domains, emails, infra).',
    { kali: K('maltego'), debian: GUI, notes: 'OSINT on people needs a lawful basis; W Agent plans cover own-asset footprint only.' }),
  T('knockpy', 'Knockpy', 'osint', ['ethical-hacking', 'website-hacking'],
    'GPL-3.0 (verify upstream)', 'passive', 'dry-run-plan',
    'Subdomain enumeration of your own domain to find forgotten hosts.',
    { kali: K('knockpy'), debian: 'pipx install knockpy (lab VM).', notes: 'Passive sources only in the planned argv.' }),
  T('amass', 'OWASP Amass', 'osint', ['bug-bounty', 'osint'],
    'Apache-2.0', 'passive', 'dry-run-plan',
    'External asset discovery for domains you own/are authorized for.',
    { kali: K('amass'), debian: 'Download release from GitHub (owasp-amass/amass); verify checksum.', notes: 'Planned argv is -passive only; active enumeration is a separate approval.' },
    { source: 'complementary' }),
  T('theharvester', 'theHarvester', 'osint', ['osint', 'ceh-prep'],
    'GPL-2.0', 'passive', 'manual-only',
    'Check what emails/hosts of your own domain are publicly exposed.',
    { kali: K('theharvester'), debian: 'pipx install theHarvester (lab VM).', notes: 'Own-domain footprint checks; no person-targeting plans.' },
    { source: 'complementary' }),
  T('shodan', 'Shodan', 'osint', ['osint', 'ceh-prep'],
    'Proprietary (API tiers)', 'passive', 'manual-only',
    'See your own IPs/services as the internet sees them; alert on new exposure.',
    { kali: 'pipx install shodan (own API key).', debian: 'pipx install shodan (own API key).', notes: 'Query your own netblocks; no scanning of third parties from W Agent.' },
    { source: 'complementary' }),

  /* ----------------------------------------------------------- vulnerability */
  T('nexpose', 'Nexpose / InsightVM (Rapid7)', 'vulnerability', ['ethical-hacking'],
    'Proprietary', 'active', 'manual-only',
    'Authenticated vuln management for assets you own.',
    { kali: GUI, debian: GUI, notes: 'Commercial; Greenbone/OpenVAS or nuclei+trivy cover the free defensive path.' }),
  T('openvas', 'Greenbone OpenVAS', 'vulnerability', ['ceh-prep'],
    'GPL-2.0 (scanner) / AGPL-3.0 (manager/UI)', 'active', 'manual-only',
    'Free network vuln scanner for your own lab/estate.',
    { kali: K('gvm'), debian: 'Use Greenbone community containers in the lab.', notes: 'Heavy stack; run inside the lab, credentialed scans only with owner-supplied test creds.' },
    { source: 'complementary' }),
  T('nuclei', 'Nuclei', 'vulnerability', ['bug-bounty'],
    'MIT', 'active', 'dry-run-plan',
    'Template-based known-vuln checks (severity >= medium) on allowlisted URLs.',
    { kali: K('nuclei'), debian: 'Download release from ProjectDiscovery GitHub; verify checksum.', notes: 'Already wired as security-agent scanner "nuclei" with rate limit.' },
    { scanner: 'nuclei', source: 'complementary' }),

  /* -------------------------------------------------------------- python-lab */
  T('python', 'Python 3 (+ requests/Scapy)', 'python-lab', ['python-hacking'],
    'PSF-2.0 (Python); Apache-2.0 (requests); GPL-2.0 (Scapy)', 'passive', 'manual-only',
    'Write defensive lab programs: packet analyser, ARP-spoof detector, header/TLS checker, log parser.',
    { kali: K('python3 python3-pip python3-scapy'), debian: K('python3 python3-pip python3-scapy'),
      notes: 'zSecurity Python course also builds spoofers/backdoors/keyloggers — those exercises are refused here; the defensive counterparts are the W Agent path.' }),

  /* ------------------------------------------------- exploitation (refused) */
  T('metasploit', 'Metasploit Framework', 'exploitation', ['ethical-hacking', 'website-hacking', 'network-hacking'],
    'BSD-3-Clause (Framework; Pro proprietary)', 'intrusive', 'refused',
    'Recognition/defence: exploit framework — defence is patching, EDR, and validating fixes; no exploit automation in W Agent.',
    { kali: K('metasploit-framework'), debian: 'Rapid7 installer in lab VM.', notes: 'Catalogued only, consistent with security-subagents denylist.' }),
  T('veil', 'Veil Framework', 'exploitation', ['ethical-hacking'],
    'GPL-3.0', 'intrusive', 'refused',
    'Recognition/defence: payload/AV-evasion generator — defence is application allowlisting + EDR.',
    { kali: 'Upstream source in lab VM.', debian: 'Upstream source in lab VM.', notes: 'Catalogued only; payload generation refused.' }),
  T('backdoor-factory', 'The Backdoor Factory', 'exploitation', ['ethical-hacking'],
    'BSD-style (verify upstream)', 'intrusive', 'refused',
    'Recognition/defence: binary backdooring — defence is code signing + integrity monitoring.',
    { kali: 'Upstream source in lab VM.', debian: 'Upstream source in lab VM.', notes: 'Catalogued only; backdooring refused.' }),
  T('evilgrade', 'Evilgrade', 'exploitation', ['ethical-hacking'],
    'GPL (verify upstream)', 'intrusive', 'refused',
    'Recognition/defence: fake-update MITM — defence is signed updates over TLS + HSTS.',
    { kali: 'Upstream source in lab VM.', debian: 'Upstream source in lab VM.', notes: 'Catalogued only; update-spoofing refused.' }),
  T('netcat', 'Netcat', 'exploitation', ['ethical-hacking', 'website-hacking'],
    'BSD / GPL variants by implementation', 'intrusive', 'manual-only',
    'Connectivity debugging between your own lab hosts (banner check, port listener you control).',
    { kali: K('netcat-traditional'), debian: K('netcat-openbsd'), notes: 'Manual lab use only; no reverse-shell/bind-shell plans are generated.' }),

  /* ---------------------------------------------------- credential (refused) */
  T('hydra', 'THC-Hydra', 'credential', ['website-hacking'],
    'AGPL-3.0', 'intrusive', 'refused',
    'Recognition/defence: online password guessing — defence is MFA, rate-limiting, lockout, breached-password screening.',
    { kali: K('hydra'), debian: K('hydra'), notes: 'Catalogued only; credential attacks refused, incl. "just test the login".' }),
  T('hashcat', 'Hashcat', 'credential', ['network-hacking', 'ceh-prep'],
    'MIT', 'intrusive', 'refused',
    'Recognition/defence: offline hash cracking — defence is Argon2/bcrypt, long passphrases, WPA3.',
    { kali: K('hashcat'), debian: K('hashcat'), notes: 'Catalogued only; W Agent does not crack hashes/passwords, even supplied ones.' },
    { source: 'complementary' }),
  T('john', 'John the Ripper', 'credential', ['ceh-prep'],
    'GPL-2.0', 'intrusive', 'refused',
    'Recognition/defence: password auditing/cracking — same defences as hashcat.',
    { kali: K('john'), debian: K('john'), notes: 'Catalogued only.' },
    { source: 'complementary' }),
  T('crunch', 'Crunch', 'credential', ['ethical-hacking'],
    'GPL-2.0 (verify package)', 'intrusive', 'refused',
    'Recognition/defence: wordlist generator feeding credential attacks.',
    { kali: K('crunch'), debian: K('crunch'), notes: 'Catalogued only; wordlist generation for guessing refused.' }),

  /* ----------------------------------------------- social-engineering (refused) */
  T('setoolkit', 'Social-Engineer Toolkit (SET)', 'social-engineering', ['ethical-hacking', 'social-engineering'],
    'BSD-3-Clause (TrustedSec)', 'intrusive', 'refused',
    'Recognition/defence: phishing/payload vectors — defence is phishing-resistant MFA (passkeys), DMARC, user reporting flow.',
    { kali: K('set'), debian: 'Upstream source in lab VM.', notes: 'Catalogued only; phishing automation refused.' }),
  T('gophish', 'Gophish', 'social-engineering', ['social-engineering', 'phishing'],
    'MIT', 'intrusive', 'refused',
    'Awareness-programme context only: any simulation needs written org authorization, HR/legal sign-off and a no-credential-capture design — run by the org, not automated by W Agent.',
    { kali: K('gophish'), debian: 'Download release from GitHub (gophish/gophish); verify checksum.', notes: 'Catalogued only; W Agent will not plan/send phishing, even "awareness" sends.' },
    { source: 'complementary' }),
  T('king-phisher', 'King Phisher', 'social-engineering', ['social-engineering', 'phishing'],
    'BSD-style (verify upstream); unmaintained/legacy', 'intrusive', 'refused',
    'Legacy phishing campaign toolkit; superseded by Gophish for awareness programmes.',
    { kali: 'Upstream source in lab VM (legacy).', debian: 'Upstream source in lab VM (legacy).', notes: 'Catalogued only; unmaintained — do not deploy.' },
    { source: 'complementary' }),
  T('evilginx', 'Evilginx', 'social-engineering', ['social-engineering', 'phishing'],
    'BSD-3-Clause (core; Pro commercial)', 'intrusive', 'refused',
    'Recognition/defence: AiTM session-theft proxy — defence is passkeys/FIDO2, token binding, Conditional Access.',
    { kali: 'Upstream source in lab VM.', debian: 'Upstream source in lab VM.', notes: 'Catalogued only; MFA-bypass/phishing proxy refused.' },
    { source: 'complementary' }),

  /* ---------------------------------------------------------------- defence */
  T('trivy', 'Trivy', 'defence', ['cybersecurity'],
    'Apache-2.0', 'passive', 'dry-run-plan',
    'Dependency/container CVE + SBOM scan of your own code (local path).',
    { kali: 'Download release from Aqua Security GitHub; verify checksum.', debian: 'Download release from Aqua Security GitHub; verify checksum.', notes: 'Already wired as security-agent scanner "trivy" (local path, no target).' },
    { scanner: 'trivy', source: 'complementary' }),
  T('gitleaks', 'Gitleaks', 'defence', ['cybersecurity'],
    'MIT', 'passive', 'dry-run-plan',
    'Secret scan of your own repos/history; rotate anything found (values never reported).',
    { kali: 'Download release from GitHub (gitleaks/gitleaks); verify checksum.', debian: 'Download release from GitHub (gitleaks/gitleaks); verify checksum.', notes: 'Already wired as security-agent scanner "gitleaks" (local path, no target).' },
    { scanner: 'gitleaks', source: 'complementary' }),
];

const BY_ID = new Map(TOOLS.map(t => [t.id, t]));
function getTool(id) {
  const tool = BY_ID.get(String(id || '').toLowerCase());
  if (!tool) throw new SecurityError(`Unknown ZSECURITY tool: ${id}. Use listTools() for the catalog.`, { code: 'bad_tool' });
  return tool;
}
function listTools(filter = {}) {
  const q = String(filter.q || '').trim().toLowerCase();
  return TOOLS.filter(t =>
    (!filter.category || t.category === filter.category) &&
    (!filter.risk || t.risk === filter.risk) &&
    (!filter.automation || t.automation === filter.automation) &&
    (!filter.course || t.courses.includes(filter.course)) &&
    (!filter.source || t.source === filter.source) &&
    (!q || `${t.id} ${t.name} ${t.category} ${t.defensiveUse}`.toLowerCase().includes(q)))
    .map(t => ({ ...t, courses: [...t.courses], install: { ...t.install } }));
}
function counts() {
  const by = (k) => TOOLS.reduce((a, t) => ((a[t[k]] = (a[t[k]] || 0) + 1), a), {});
  return { total: TOOLS.length, byCategory: by('category'), byRisk: by('risk'),
    byAutomation: by('automation'), bySource: by('source') };
}

/* --------------------------------------------------------- install guides */
function installGuide(id, { platform = 'kali', audit = null } = {}) {
  const tool = getTool(id);
  if (!['kali', 'debian'].includes(platform)) {
    throw new SecurityError(`Unknown platform "${platform}" (kali|debian).`, { code: 'bad_platform' });
  }
  const guide = {
    tool: tool.id, name: tool.name, platform, license: tool.license,
    risk: tool.risk, automation: tool.automation,
    steps: [
      'Use an isolated lab VM (host-only/NAT) you own; snapshot before installing.',
      tool.install[platform],
      'Verify the package signature/checksum from the vendor/project site before running anything.',
      tool.install.notes,
      tool.automation === 'refused'
        ? 'W Agent catalogues this tool for recognition/defence only — it will not plan or run it.'
        : 'Any use against a target still needs a written-authorization record + allowlist (planTool enforces it).',
    ],
    executes: false,
  };
  if (audit) audit.record('zsecurity_install_guide', { tool: tool.id, platform });
  return guide;
}

/* -------------------------------------------------------- dry-run planning */
const IFACE_RE = /^(lo|eth\d+|ens\d+|enp\d+s\d+|wlan\d+|docker\d+)$/;
function httpsUrl(target) { return target.includes('://') ? target : `https://${target}`; }

/* Fixed argv shapes only. `ctx` = { target, engagement, localPath, iface }.
 * The target reaching here has already passed assertInScope. */
const PLAN_BUILDERS = {
  nmap: ({ target }) => ['nmap', '-sV', '--top-ports', '200', '-T3', '--open', '-oX', '-', target],
  nuclei: ({ target }) => ['nuclei', '-u', httpsUrl(target), '-severity', 'medium,high,critical',
    '-jsonl', '-silent', '-rate-limit', '20'],
  trivy: ({ localPath }) => ['trivy', 'fs', '--format', 'json', '--severity', 'MEDIUM,HIGH,CRITICAL',
    '--quiet', localPath || '.'],
  gitleaks: ({ localPath }) => ['gitleaks', 'detect', '--source', localPath || '.',
    '--report-format', 'json', '--report-path', '-', '--no-banner'],
  'owasp-zap': ({ target }) => ['zaproxy', '-cmd', '-quickurl', httpsUrl(target), '-quickprogress'],
  dirb: ({ target }) => ['dirb', httpsUrl(target), '-S'],
  nikto: ({ target }) => ['nikto', '-h', target, '-nointeractive'],
  knockpy: ({ target }) => ['knockpy', target],
  amass: ({ target }) => ['amass', 'enum', '-passive', '-d', target],
  wireshark: ({ iface }) => ['tshark', '-i', iface, '-c', '100'],
  netdiscover: ({ cidr }) => ['netdiscover', '-r', cidr, '-P'],
};
const LOCAL_TOOLS = new Set(['trivy', 'gitleaks']);

/**
 * Plan one catalogued tool. Dry-run by default and, for most tools,
 * dry-run only: execution (dryRun:false) delegates to
 * security-agent.runScan solely for tools backed by its scanner hooks
 * (nmap/nuclei/trivy/gitleaks), which re-checks scope + approval.
 * opts: { target, engagement, approve, audit, dryRun=true, localPath,
 *         iface, ownNetworkAttested }
 */
async function planTool(id, opts = {}) {
  const tool = getTool(id);
  const audit = opts.audit || new AuditLog();
  if (tool.automation === 'refused' || tool.risk === 'intrusive') {
    audit.record('zsecurity_refused', { tool: tool.id, risk: tool.risk, target: opts.target || null });
    throw new SecurityError(
      `Refused: "${tool.id}" is intrusive (${tool.category}). Catalogued for recognition/defence only — ` +
      'no exploit/credential/wireless-attack/phishing automation, and no approval override.',
      { code: 'intrusive_refused' });
  }
  if (tool.automation === 'manual-only') {
    // Manual tools still get a scope check when a target is named, so a
    // plan can never silently bless an out-of-scope host.
    let target = null;
    if (opts.target) target = assertInScope(opts.target, opts.engagement || {}).target;
    audit.record('zsecurity_manual_plan', { tool: tool.id, target });
    return { tool: tool.id, risk: tool.risk, automation: tool.automation, target,
      dryRun: true, argv: null, executes: false,
      checklist: [tool.defensiveUse, tool.install.notes,
        'Manual lab use only; keep the authorization record with your notes/evidence.'] };
  }
  // dry-run-plan tools
  let ctx = { localPath: opts.localPath || null };
  if (tool.id === 'wireshark') {
    const iface = String(opts.iface || 'lo');
    if (!IFACE_RE.test(iface)) throw new SecurityError(`Refused: interface "${iface}" not in the allowlist shape.`, { code: 'bad_interface' });
    if (iface !== 'lo' && opts.ownNetworkAttested !== true) {
      throw new SecurityError('Refused: capturing a non-loopback interface needs ownNetworkAttested:true ' +
        '(your own network/premises, with authorization).', { code: 'authorization_required' });
    }
    // Authorization record still required (one code path), target = localhost lab.
    assertInScope('localhost', opts.engagement || {});
    ctx = { ...ctx, iface, target: 'localhost' };
  } else if (LOCAL_TOOLS.has(tool.id)) {
    ctx = { ...ctx, target: opts.localPath || '.' };
  } else {
    ctx.target = assertInScope(opts.target, opts.engagement || {}).target;
    if (tool.id === 'netdiscover') {
      const cidr = (opts.engagement.targets || []).map(normaliseTarget)
        .find(e => e.includes('/') && sec.matchesAllowlist(ctx.target, e));
      if (!cidr) throw new SecurityError('Refused: netdiscover needs an allowlisted lab CIDR containing the target.',
        { code: 'scope_denied' });
      if (!/^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|127\.)/.test(cidr)) {
        throw new SecurityError(`Refused: ${cidr} is not a private/lab range; netdiscover is own-LAN only.`,
          { code: 'scope_denied' });
      }
      ctx.cidr = cidr;
    }
  }
  const argv = PLAN_BUILDERS[tool.id](ctx);
  audit.record('zsecurity_planned', { tool: tool.id, target: ctx.target, risk: tool.risk,
    dryRun: opts.dryRun !== false });
  if (opts.dryRun !== false) {
    return { tool: tool.id, risk: tool.risk, automation: tool.automation,
      target: ctx.target, argv, dryRun: true, executes: false,
      approvalRequiredToExecute: tool.risk === 'active' };
  }
  if (!tool.scanner) {
    audit.record('zsecurity_plan_only', { tool: tool.id, target: ctx.target });
    throw new SecurityError(`"${tool.id}" is plan-only in W Agent (dry-run argv above); ` +
      'run it manually in your lab under the authorization record, or use a security-agent scanner.',
      { code: 'plan_only' });
  }
  const res = await sec.runScan(tool.scanner, ctx.target, {
    engagement: opts.engagement, approve: opts.approve, audit,
    dryRun: false, localPath: opts.localPath, runner: opts.runner, env: opts.env,
  });
  return { tool: tool.id, risk: tool.risk, automation: tool.automation, ...res, executes: true };
}

/* ----------------------------------------------------------- learning path */
/* Defensive re-ordering of the zSecurity curriculum arc: lab → discovery →
 * traffic → web/OSINT → vuln/defence, with refused tools as recognition
 * reading at the end of each stage, never as exercises. */
const LEARNING_PATH = [
  { stage: 'lab', tools: ['kali-linux', 'virtualbox', 'python'],
    goal: 'Isolated host-only lab, snapshots, defensive Python (packet analyser, ARP-spoof detector).' },
  { stage: 'network-discovery', tools: ['nmap', 'zenmap', 'netdiscover'],
    goal: 'Inventory your lab; every scan scope-checked + dry-run planned first.' },
  { stage: 'traffic-analysis', tools: ['wireshark', 'kismet'],
    goal: 'Read your own traffic; recognise bettercap/arpspoof/aircrack-ng indicators and the controls that stop them.' },
  { stage: 'web-and-osint', tools: ['owasp-zap', 'burp-suite', 'dirb', 'nikto', 'knockpy', 'amass', 'maltego', 'shodan'],
    goal: 'Test your own app/site and public footprint; sqlmap/weevely/beef/hydra are recognition-only.' },
  { stage: 'vuln-and-defence', tools: ['nuclei', 'openvas', 'trivy', 'gitleaks'],
    goal: 'Known-vuln, dependency and secret scanning of your own assets; report + retest.' },
  { stage: 'recognition-only', tools: ['metasploit', 'setoolkit', 'gophish', 'evilginx', 'hashcat'],
    goal: 'Know what these do and the defences (patching, passkeys, MFA, strong hashing); W Agent never runs them.' },
];
function learningPath() {
  return LEARNING_PATH.map(s => ({ ...s, tools: s.tools.map(id => {
    const t = BY_ID.get(id); return { id, name: t.name, risk: t.risk, automation: t.automation };
  }) }));
}

/* ------------------------------------------------------------ tool defs */
const TOOL_DEFS = [
  { name: 'zsecurity_catalog', description: 'List/search the zSecurity-curriculum tool catalog with category, licence, risk level and automation policy (dry-run-plan/manual-only/refused). Read-only.',
    parameters: { type: 'object', properties: { q: { type: 'string' }, category: { type: 'string', enum: CATEGORIES },
      risk: { type: 'string', enum: RISK_LEVELS }, course: { type: 'string' } } } },
  { name: 'zsecurity_install_guide', description: 'Lab-VM install guide (text only, executes nothing) for a catalogued tool.',
    parameters: { type: 'object', required: ['tool'], properties: { tool: { type: 'string' },
      platform: { type: 'string', enum: ['kali', 'debian'] } } } },
  { name: 'zsecurity_plan', description: 'Dry-run command plan for an authorized target (written authorization + allowlist required). Intrusive tools are refused; execution only via security-agent scanners with approval.',
    parameters: { type: 'object', required: ['tool'], properties: { tool: { type: 'string' },
      target: { type: 'string' }, dryRun: { type: 'boolean', default: true } } } },
  { name: 'zsecurity_learning_path', description: 'Defensive learning path re-ordering the zSecurity curriculum arc (lab to defence, recognition-only last).',
    parameters: { type: 'object', properties: {} } },
];

module.exports = {
  TOOLS, CATEGORIES, RISK_LEVELS, AUTOMATION, LEARNING_PATH, TOOL_DEFS,
  getTool, listTools, counts, installGuide, planTool, learningPath,
  // re-exported so parent wiring needs one require for the scope gate
  assertInScope, AuditLog, SecurityError,
};
