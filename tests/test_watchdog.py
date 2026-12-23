import os, subprocess, tempfile, time, unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]


class WatchdogTest(unittest.TestCase):
    def setup_env(self, root, uci_map, bird_out='', wg_map=None, ping_ok=None, ifup_fail=None):
        wg_map = wg_map or {}
        ping_ok = set(ping_ok or [])
        ifup_fail = set(ifup_fail or [])
        bin_dir = root / 'bin'
        bin_dir.mkdir(exist_ok=True)
        lock_dir = root / 'locks'
        lock_dir.mkdir(exist_ok=True)
        tmp_dir = root / 'tmp'
        tmp_dir.mkdir(exist_ok=True)
        events = root / 'events.log'

        uci_show_lines = []
        for k, v in uci_map.items():
            if k.startswith('dn42.') and k.count('.') == 1:
                uci_show_lines.append(f'{k}={v}')
            else:
                uci_show_lines.append(f"{k}='{v}'")

        uci_cases = []
        for k, v in uci_map.items():
            uci_cases.append(f"  '{k}') printf '%s\\n' '{v}' ;;")
        uci_script = (
            '#!/bin/sh\n'
            'if [ "$1" = -q ]; then shift; fi\n'
            'if [ "$1" = show ] && [ "$2" = dn42 ]; then\n'
            '  cat <<\'EOF\'\n'
            + '\n'.join(uci_show_lines)
            + '\nEOF\n'
            '  exit 0\n'
            'fi\n'
            'if [ "$1" = get ]; then\n'
            '  case "$2" in\n'
            + '\n'.join(uci_cases)
            + '\n  *) exit 1 ;;\n'
            '  esac\n'
            '  exit 0\n'
            'fi\n'
            'exit 1\n'
        )

        wg_cases = []
        for iface, val in wg_map.items():
            if val is None:
                wg_cases.append(f"  '{iface}') echo 'Unable to access interface' >&2; exit 1 ;;")
            else:
                wg_cases.append(f"  '{iface}') printf '%s\\n' '{val}' ;;")
        wg_script = (
            '#!/bin/sh\n'
            'iface="$2"\n'
            'case "$iface" in\n'
            + '\n'.join(wg_cases)
            + '\n  *) echo "No such device" >&2; exit 1 ;;\n'
            'esac\n'
        )

        birdc_script = '#!/bin/sh\ncat <<\'EOF\'\n' + bird_out + '\nEOF\n'

        ping_checks = ' '.join(f'"{i}"' for i in ping_ok)
        ping_script = (
            '#!/bin/sh\n'
            f'echo "ping $*" >> "{events}"\n'
            'iface=""\n'
            'while [ $# -gt 0 ]; do\n'
            '  if [ "$1" = -I ]; then iface="$2"; shift; fi\n'
            '  shift\n'
            'done\n'
            f'for ok in {ping_checks}; do [ "$iface" = "$ok" ] && exit 0; done\n'
            'exit 1\n'
        )

        ifdown_script = f'#!/bin/sh\necho "ifdown $1" >> "{events}"\nexit 0\n'
        fail_checks = ' '.join(f'"{i}"' for i in ifup_fail)
        ifup_script = (
            '#!/bin/sh\n'
            f'echo "ifup $1" >> "{events}"\n'
            f'for bad in {fail_checks}; do [ "$1" = "$bad" ] && exit 1; done\n'
            'exit 0\n'
        )
        logger_script = f'#!/bin/sh\necho "logger $*" >> "{events}"\nexit 0\n'

        for name, content in {
            'uci': uci_script,
            'wg': wg_script,
            'birdc': birdc_script,
            'ping': ping_script,
            'ifdown': ifdown_script,
            'ifup': ifup_script,
            'logger': logger_script,
        }.items():
            f = bin_dir / name
            f.write_text(content)
            f.chmod(0o755)

        src = (ROOT / 'root/usr/libexec/dn42/watchdog').read_text()
        src = (
            src.replace('export PATH=/usr/sbin:/usr/bin:/sbin:/bin', f'export PATH={bin_dir}:/usr/bin:/bin')
            .replace('/var/lock', str(lock_dir))
            .replace('/tmp/dn42-watchdog', str(tmp_dir / 'dn42-watchdog'))
        )
        script = root / 'watchdog'
        script.write_text(src)
        script.chmod(0o755)
        return script, events, lock_dir, tmp_dir

    def test_healthy_bgp_established_no_restart(self):
        with tempfile.TemporaryDirectory() as d:
            root = Path(d)
            uci_map = {
                'dn42.peer1': 'peer',
                'dn42.peer1.enabled': '1',
                'dn42.peer1.iface': 'wg1',
                'dn42.peer1.remote_lla': 'fe80::2',
                'network.wg1.dn42_owner': 'peer1',
            }
            bird = 'dn42_peer1 BGP --- up 00:10:00 Established'
            script, events, _, tmp_dir = self.setup_env(root, uci_map, bird_out=bird, wg_map={'wg1': 'KEY\t0'})
            r = subprocess.run(['sh', str(script)], capture_output=True, text=True)
            self.assertEqual(r.returncode, 0, r.stderr + r.stdout)
            self.assertFalse(events.exists())
            self.assertIn('checked=1 healthy=1 restarted=0', (tmp_dir / 'dn42-watchdog-result').read_text())

    def test_healthy_fresh_handshake_when_bgp_down_no_restart(self):
        with tempfile.TemporaryDirectory() as d:
            root = Path(d)
            now = int(time.time())
            uci_map = {
                'dn42.peer1': 'peer',
                'dn42.peer1.enabled': '1',
                'dn42.peer1.iface': 'wg1',
                'dn42.peer1.remote_lla': 'fe80::2',
                'network.wg1.dn42_owner': 'peer1',
            }
            bird = 'dn42_peer1 BGP --- down 00:10:00 Disabled'
            script, events, _, _ = self.setup_env(root, uci_map, bird_out=bird, wg_map={'wg1': f'KEY\t{now - 30}'})
            r = subprocess.run(['sh', str(script)], capture_output=True, text=True)
            self.assertEqual(r.returncode, 0, r.stderr + r.stdout)
            self.assertFalse(events.exists())

    def test_healthy_lla_ping_succeeds_no_restart(self):
        with tempfile.TemporaryDirectory() as d:
            root = Path(d)
            uci_map = {
                'dn42.peer1': 'peer',
                'dn42.peer1.enabled': '1',
                'dn42.peer1.iface': 'wg1',
                'dn42.peer1.remote_lla': 'fe80::2',
                'network.wg1.dn42_owner': 'peer1',
            }
            bird = 'dn42_peer1 BGP --- start 00:10:00 Active'
            script, events, _, _ = self.setup_env(root, uci_map, bird_out=bird, wg_map={'wg1': 'KEY\t0'}, ping_ok=['wg1'])
            r = subprocess.run(['sh', str(script)], capture_output=True, text=True)
            self.assertEqual(r.returncode, 0, r.stderr + r.stdout)
            ev = events.read_text()
            self.assertIn('ping -6 -I wg1', ev)
            self.assertNotIn('ifup', ev)

    def test_disconnected_restarts_wg_and_respects_cooldown(self):
        with tempfile.TemporaryDirectory() as d:
            root = Path(d)
            uci_map = {
                'dn42.settings.watchdog_timeout': '180',
                'dn42.settings.watchdog_cooldown': '300',
                'dn42.peer1': 'peer',
                'dn42.peer1.enabled': '1',
                'dn42.peer1.iface': 'wg1',
                'dn42.peer1.remote_lla': 'fe80::2',
                'network.wg1.dn42_owner': 'peer1',
            }
            bird = 'dn42_peer1 BGP --- start 00:10:00 Active'
            script, events, _, tmp_dir = self.setup_env(root, uci_map, bird_out=bird, wg_map={'wg1': 'KEY\t100'})
            r1 = subprocess.run(['sh', str(script)], capture_output=True, text=True)
            self.assertEqual(r1.returncode, 0, r1.stderr + r1.stdout)
            ev1 = events.read_text()
            self.assertIn('ifdown wg1', ev1)
            self.assertIn('ifup wg1', ev1)
            self.assertIn('restarted=1', (tmp_dir / 'dn42-watchdog-result').read_text())

            events.unlink()
            r2 = subprocess.run(['sh', str(script)], capture_output=True, text=True)
            self.assertEqual(r2.returncode, 0, r2.stderr + r2.stdout)
            self.assertNotIn('ifup', events.read_text())
            self.assertIn('skipped=1', (tmp_dir / 'dn42-watchdog-result').read_text())

            events.unlink()
            r3 = subprocess.run(['sh', str(script), '--force'], capture_output=True, text=True)
            self.assertEqual(r3.returncode, 0, r3.stderr + r3.stdout)
            self.assertIn('ifup wg1', events.read_text())
            self.assertIn('restarted=1', (tmp_dir / 'dn42-watchdog-result').read_text())

    def test_wg_interface_missing_restarts_wg(self):
        with tempfile.TemporaryDirectory() as d:
            root = Path(d)
            uci_map = {
                'dn42.peer1': 'peer',
                'dn42.peer1.enabled': '1',
                'dn42.peer1.iface': 'wg1',
                'dn42.peer1.remote_lla': 'fe80::2',
                'network.wg1.dn42_owner': 'peer1',
            }
            script, events, _, _ = self.setup_env(root, uci_map, wg_map={'wg1': None})
            r = subprocess.run(['sh', str(script)], capture_output=True, text=True)
            self.assertEqual(r.returncode, 0, r.stderr + r.stdout)
            self.assertIn('ifup wg1', events.read_text())

    def test_disabled_or_watchdog_off_or_unowned_skipped(self):
        with tempfile.TemporaryDirectory() as d:
            root = Path(d)
            uci_map = {
                'dn42.p_disabled': 'peer',
                'dn42.p_disabled.enabled': '0',
                'dn42.p_disabled.iface': 'wg_dis',
                'network.wg_dis.dn42_owner': 'p_disabled',
                'dn42.p_off': 'peer',
                'dn42.p_off.enabled': '1',
                'dn42.p_off.watchdog': '0',
                'dn42.p_off.iface': 'wg_off',
                'network.wg_off.dn42_owner': 'p_off',
                'dn42.p_foreign': 'peer',
                'dn42.p_foreign.enabled': '1',
                'dn42.p_foreign.iface': 'wg_for',
                'network.wg_for.dn42_owner': 'someone_else',
            }
            script, events, _, tmp_dir = self.setup_env(root, uci_map)
            r = subprocess.run(['sh', str(script)], capture_output=True, text=True)
            self.assertEqual(r.returncode, 0, r.stderr + r.stdout)
            self.assertFalse(events.exists())
            self.assertIn('checked=0', (tmp_dir / 'dn42-watchdog-result').read_text())

    def test_busy_luci_lock_skips_unless_caller_holds_lock(self):
        with tempfile.TemporaryDirectory() as d:
            root = Path(d)
            uci_map = {
                'dn42.peer1': 'peer',
                'dn42.peer1.enabled': '1',
                'dn42.peer1.iface': 'wg1',
                'dn42.peer1.remote_lla': 'fe80::2',
                'network.wg1.dn42_owner': 'peer1',
            }
            script, events, lock_dir, tmp_dir = self.setup_env(root, uci_map, wg_map={'wg1': None})
            (lock_dir / 'dn42-luci').mkdir()
            r1 = subprocess.run(['sh', str(script)], capture_output=True, text=True)
            self.assertEqual(r1.returncode, 0, r1.stderr + r1.stdout)
            self.assertFalse(events.exists())
            self.assertIn('skipped=1', (tmp_dir / 'dn42-watchdog-result').read_text())

            r2 = subprocess.run(
                ['sh', str(script), '--force'],
                env={**os.environ, 'DN42_HAVE_LOCK': '1'},
                capture_output=True,
                text=True,
            )
            self.assertEqual(r2.returncode, 0, r2.stderr + r2.stdout)
            self.assertIn('ifup wg1', events.read_text())
            self.assertTrue((lock_dir / 'dn42-luci').is_dir())


class ScheduleTest(unittest.TestCase):
    def run_schedule(self, settings, initial_cron=''):
        with tempfile.TemporaryDirectory() as d:
            root = Path(d)
            bin_dir = root / 'bin'
            bin_dir.mkdir()
            crontabs = root / 'crontabs'
            crontabs.mkdir()
            cron_file = crontabs / 'root'
            cron_file.write_text(initial_cron)
            cron_restarted = root / 'cron_restarted'

            cases = '\n'.join(f"  'dn42.settings.{k}') echo '{v}' ;;" for k, v in settings.items())
            uci_script = (
                '#!/bin/sh\n'
                'if [ "$1" = -q ]; then shift; fi\n'
                'case "$2" in\n'
                + cases
                + '\n  *) exit 1 ;;\n'
                'esac\n'
            )
            (bin_dir / 'uci').write_text(uci_script)
            (bin_dir / 'uci').chmod(0o755)
            cron_init = root / 'cron-init'
            cron_init.write_text(f'#!/bin/sh\necho "$1" > "{cron_restarted}"\n')
            cron_init.chmod(0o755)

            src = (ROOT / 'root/usr/libexec/dn42/schedule').read_text()
            src = (
                src.replace('/etc/crontabs', str(crontabs))
                .replace('/etc/init.d/cron', str(cron_init))
            )
            script = root / 'schedule'
            script.write_text(src)
            r = subprocess.run(
                ['sh', str(script)],
                env={**os.environ, 'PATH': f'{bin_dir}:/usr/bin:/bin'},
                capture_output=True,
                text=True,
            )
            return r.returncode, cron_file.read_text(), r.stdout + r.stderr, cron_restarted.exists()

    def test_enables_both_roa_and_watchdog(self):
        rc, cron, out, restarted = self.run_schedule(
            {'roa_auto': '1', 'roa_minute': '23', 'watchdog_auto': '1', 'watchdog_interval': '5'},
            initial_cron='0 3 * * * /bin/other\n# 0 * * * * /etc/bird/update-roa.sh\n',
        )
        self.assertEqual(rc, 0, out)
        self.assertTrue(restarted)
        self.assertIn('0 3 * * * /bin/other', cron)
        self.assertIn('23 * * * * /usr/libexec/dn42/update-roa >> /tmp/dn42-roa.log 2>&1 # luci-app-dn42', cron)
        self.assertIn('*/5 * * * * /usr/libexec/dn42/watchdog >/dev/null 2>&1 # luci-app-dn42-watchdog', cron)

    def test_interval_1_and_60_and_disable_with_existing_external_roa(self):
        rc, cron, out, _ = self.run_schedule(
            {'roa_auto': '0', 'watchdog_auto': '1', 'watchdog_interval': '1'},
            initial_cron='10 * * * * /etc/bird/update-roa.sh\n17 * * * * /usr/libexec/dn42/update-roa >> /tmp/dn42-roa.log 2>&1 # luci-app-dn42\n',
        )
        self.assertEqual(rc, 0, out)
        self.assertNotIn('# luci-app-dn42\n', cron)
        self.assertIn('* * * * * /usr/libexec/dn42/watchdog >/dev/null 2>&1 # luci-app-dn42-watchdog', cron)

        rc60, cron60, out60, _ = self.run_schedule({'roa_auto': '0', 'watchdog_auto': '1', 'watchdog_interval': '60'})
        self.assertEqual(rc60, 0, out60)
        self.assertIn('0 * * * * /usr/libexec/dn42/watchdog >/dev/null 2>&1 # luci-app-dn42-watchdog', cron60)

    def test_rejects_active_external_roa_when_enabling_roa(self):
        rc, _, out, restarted = self.run_schedule(
            {'roa_auto': '1', 'watchdog_auto': '0'},
            initial_cron='10 * * * * /etc/bird/update-roa.sh\n',
        )
        self.assertNotEqual(rc, 0)
        self.assertFalse(restarted)
        self.assertIn('已有 ROA 定时任务', out)


if __name__ == '__main__':
    unittest.main()
