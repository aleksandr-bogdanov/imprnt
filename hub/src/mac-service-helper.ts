import { dirname } from "node:path";
import { createHash } from "node:crypto";
import type { Home } from "./home.ts";
import type { Rendered } from "./services.ts";

/** A home gets its own privileged helper and grant, even when the account installs another home (IH04 X42). */
export const macHelperName = (home: Home, uid: number) => `imprnt-hub-${uid}-${createHash("sha256").update(home.root).digest("hex")}`;

/** A standalone helper interpreted by macOS's system Ruby, never by account-writable Hub code.
 * The root-owned copy pins the account, home and complete plist schema. The account's Bun command and PATH
 * may change, and the Hub entry point may move within its install directory. No extra plist keys are accepted.
 */
export function macHelper(d: { home: Home; hub: { bun: string; cli: string }; definitions: Rendered[]; directory: string; helper: string; sudoers: string; launchctl: string }): string {
  const config = JSON.stringify({ home: d.home.root, services: d.home.services, install: dirname(d.hub.cli),
    templates: Object.fromEntries(d.definitions.map((r) => [r.label, r.text])), directory: d.directory, helper: d.helper, sudoers: d.sudoers, launchctl: d.launchctl });
  return "#!/usr/bin/ruby --disable-gems\n" + `ENV.replace('PATH' => '/usr/bin:/bin', 'LANG' => 'C')\nrequire 'json'\nrequire 'open3'\nrequire 'securerandom'\nC = JSON.parse('${config.replace(/\\/g, "\\\\").replace(/'/g, "\\'")}')\n` + String.raw`
ARGS = /  <key>ProgramArguments<\/key>\n  <array>\n((?:    <string>[^<]*<\/string>\n)+)  <\/array>/
PATH_VALUE = /    <key>PATH<\/key><string>([^<]*)<\/string>/
def check(ok, cause = 'DEFINITION')
  raise 'SERVICE_' + cause unless ok
end
def plain(base, path)
  check(path.start_with?(base + '/') && File.expand_path(path) == path, 'PATH')
  at = base
  path.delete_prefix(base + '/').split('/').each do |part|
    at = File.join(at, part)
    check(!File.symlink?(at), 'PATH')
  end
end
def text_at(path)
  File.open(path, File::RDONLY | File::NOFOLLOW) do |f|
    check(f.stat.file? && f.stat.size < 1048576)
    f.read
  end
end
def decoded(v)
  value = v.gsub('&lt;', '<').gsub('&gt;', '>').gsub('&amp;', '&')
  check(value.gsub('&', '&amp;').gsub('<', '&lt;').gsub('>', '&gt;') == v)
  value
end
# What ties a definition to this home: its label, account and key set (the template), and its part and home.
def owned(text, label)
  template = C['templates'].fetch(label)
  block = text.match(ARGS)
  path = text.match(PATH_VALUE)
  check(block && path && text.sub(ARGS, template.match(ARGS)[0]).sub(PATH_VALUE, template.match(PATH_VALUE)[0]) == template)
  decoded(path[1])
  args = block[1].scan(/    <string>([^<]*)<\/string>\n/).flatten.map { |v| decoded(v) }
  expected = template.match(ARGS)[1].scan(/    <string>([^<]*)<\/string>\n/).flatten.map { |v| decoded(v) }
  check(args[2..3] == expected[2..3])
  check(args.size == 9 && args[6..8] == [label.delete_prefix('imprnt.hub.'), '--home', C['home']]) unless label == 'imprnt.hub.database'
  [args, expected]
end
def valid(text, label, installing = false)
  args, expected = owned(text, label)
  check(args[1..3] == expected[1..3]) # The account's log launcher, part and home are fixed.
  check(File.expand_path(args[0]) == args[0] && File.basename(args[0]) == 'bun', 'RUNTIME')
  # A missing old runtime must not prevent replacement or removal of our own definition.
  check(File.file?(args[0]) && File.executable?(args[0]), 'RUNTIME') if installing
  runtime = args[0]
  args = args.drop(4)
  if label == 'imprnt.hub.database'
    check(args == expected.drop(4))
  else
    check(args[0] == runtime, 'RUNTIME')
    plain(C['install'], args[1])
  end
  text
end
def ctl(*args)
  output, status = Open3.capture2e(C['launchctl'], *args)
  [output, status.exitstatus]
end
def must(*args)
  output, status = ctl(*args)
  raise 'SERVICE_CONTROL' unless status == 0
  output
end
def state(label)
  output, status = ctl('print', 'system/' + label)
  return nil if status == 113
  raise 'SERVICE_CONTROL' unless status == 0
  path = output[/^\s*path = (.+)$/, 1]
  check([File.join(C['directory'], label + '.plist'), File.join(C['services'], label + '.plist')].include?(path), 'OWNER')
  output
end
def stop(label)
  return unless state(label)
  must('bootout', 'system/' + label)
end
# A replacement compares against the whole earlier definition. Stopping or removing one needs only that it is this
# home's: root wrote it, and its launcher, runtime or install folder may have moved since, so they are not asked for.
def installed(label, replacing = false)
  path = File.join(C['directory'], label + '.plist')
  plain(C['directory'], path)
  return nil unless File.exist?(path)
  text = text_at(path)
  return valid(text, label) if replacing
  owned(text, label)
  text
end
def remove(label)
  installed(label)
  stop(label)
  path = File.join(C['directory'], label + '.plist')
  File.unlink(path) if File.exist?(path)
end
begin
  # Directories and helper must remain owned by the privileged account, without account write access.
  [C['directory'], File.dirname(C['helper']), C['helper']].each do |path|
    s = File.lstat(path)
    check(!s.symlink? && s.uid == Process.euid && (s.mode & 0022) == 0, 'PERMISSIONS')
  end
  op, label = ARGV
  if op == 'uninstall' && ARGV.size == 1
    C['templates'].each_key { |l| installed(l); state(l) }
    %w[repair chats board database].each { |part| remove('imprnt.hub.' + part) }
    File.unlink(C['sudoers']) if File.exist?(C['sudoers'])
    File.unlink(C['helper'])
  else
    check(ARGV.size == 2 && C['templates'].key?(label) && %w[register start stop remove].include?(op))
    previous = installed(label, %w[register start].include?(op))
    loaded = state(label)
    if op == 'stop'
      stop(label)
    elsif op == 'remove'
      remove(label)
    else
      source = File.join(C['services'], label + '.plist')
      plain(C['home'], source)
      text = valid(text_at(source), label, true)
      target = File.join(C['directory'], label + '.plist')
      if previous != text
        stage = target + '.' + SecureRandom.hex(12)
        begin
          File.open(stage, File::WRONLY | File::CREAT | File::EXCL, 0644) do |f|
            f.write(text)
            f.chmod(0644) # The installing account must be able to read this root-owned file, regardless of umask.
          end
          # Keep the old definition until bootout succeeds, so a refused stop is retried on replacement.
          stop(label) if loaded
          File.rename(stage, target)
        ensure
          File.unlink(stage) if File.exist?(stage)
        end
        if loaded
          loaded = nil
          must('enable', 'system/' + label)
          must('bootstrap', 'system', target)
          loaded = state(label)
        end
      end
      must('enable', 'system/' + label)
      if op == 'start'
        if !loaded
          must('bootstrap', 'system', target)
        elsif !loaded.match?(/^\s*state = running$/)
          must('kickstart', 'system/' + label)
        end
      end
    end
  end
rescue StandardError => error
  cause = case error
    when Errno::ENOENT then 'SERVICE_MISSING'
    when Errno::EACCES, Errno::EPERM then 'SERVICE_PERMISSIONS'
    else error.message.match?(/\ASERVICE_[A-Z]+\z/) ? error.message : 'SERVICE_FAILED'
  end
  warn cause
  exit 1
end
`;
}
