import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../core/data/providers.dart';
import '../../core/i18n/strings.dart';
import '../../core/sync/sync_engine.dart';
import '../../core/theme/tokens.dart';
import '../../core/theme/typography.dart';
import '../../core/util/dates.dart';
import '../../core/util/format.dart';
import '../../core/widgets/common.dart';
import '../../core/widgets/logo.dart';
import '../settings/settings_screen.dart';

/// D-16 « En-tête global »: one bar on every screen of the signed-in app. Left: back (when the route can pop), logo and
/// name. Right: sync state, bell (reminders due or late + open alerts), account avatar menu. No business rule here:
/// every figure comes from the providers of the socle.
const double kTopBarHeight = 56;

enum TopBarSync { synced, pending, syncing, offline, error }

/// Pure mapping of the sync engine state to the indicator (tested alone).
TopBarSync topBarSyncState({required bool online, required SyncPhase phase, required int unsent}) {
  if (!online || phase == SyncPhase.offline) return TopBarSync.offline;
  if (phase == SyncPhase.syncing) return TopBarSync.syncing;
  if (phase == SyncPhase.error || phase == SyncPhase.upgradeRequired) return TopBarSync.error;
  return unsent > 0 ? TopBarSync.pending : TopBarSync.synced;
}

/// Phone: first 4 and last 2 characters kept (`6571***89`); e-mail: first letter and domain (`k***@mail.com`).
String maskContact(String? v) {
  final s = (v ?? '').trim();
  if (s.isEmpty) return '';
  final at = s.indexOf('@');
  if (at > 0) return '${s[0]}***${s.substring(at)}';
  if (s.length <= 4) return s;
  final head = s.length > 6 ? 4 : 2;
  return '${s.substring(0, head)}${'*' * (s.length - head - 2)}${s.substring(s.length - 2)}';
}

/// Up to two initials of the full name; empty when there is no name.
String initialsOf(String? name) {
  final parts = (name ?? '').trim().split(RegExp(r'\s+')).where((p) => p.isNotEmpty).toList();
  if (parts.isEmpty) return '';
  String first(String p) => String.fromCharCode(p.runes.first).toUpperCase();
  return parts.length == 1 ? first(parts.first) : first(parts.first) + first(parts.last);
}

class RfTopBar extends ConsumerWidget {
  const RfTopBar({super.key, this.onBack, required this.onNavigate, this.navigatorContext});

  /// Null when there is nothing to go back to.
  final VoidCallback? onBack;
  final void Function(String path) onNavigate;

  /// Context below the app Navigator (sheets and dialogs need one); the bar itself sits above it. Default: own context.
  final BuildContext? Function()? navigatorContext;

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final top = MediaQuery.of(context).padding.top;
    return Semantics(
      container: true,
      label: 'RecallFarm',
      child: Material(
        color: RfColors.navBg,
        child: Padding(
        padding: EdgeInsets.only(top: top),
        child: SizedBox(
          height: kTopBarHeight,
          child: Row(
            children: [
              if (onBack != null)
                _IconTap(
                  label: context.tr('back'),
                  onTap: onBack!,
                  child: const Icon(Icons.arrow_back, color: RfColors.text, size: 24),
                )
              else
                const SizedBox(width: 12),
              const RfLogoMark(size: 28),
              const SizedBox(width: 8),
              Expanded(
                child: Text('RecallFarm',
                    maxLines: 1,
                    overflow: TextOverflow.clip,
                    softWrap: false,
                    style: RfType.title(size: 17, color: RfColors.text)),
              ),
              _SyncButton(navigatorContext: navigatorContext),
              _BellButton(onNavigate: onNavigate),
              _AvatarButton(onNavigate: onNavigate, navigatorContext: navigatorContext),
              const SizedBox(width: 4),
            ],
          ),
        ),
        ),
      ),
    );
  }
}

/// 48 x 48 dp touch target.
class _IconTap extends StatelessWidget {
  const _IconTap({required this.label, required this.onTap, required this.child});
  final String label;
  final VoidCallback onTap;
  final Widget child;

  @override
  Widget build(BuildContext context) => Semantics(
        button: true,
        label: label,
        excludeSemantics: true,
        child: InkResponse(
          onTap: onTap,
          radius: 24,
          child: SizedBox(width: RfSpace.minTouch, height: RfSpace.minTouch, child: Center(child: child)),
        ),
      );
}

class _Badge extends StatelessWidget {
  const _Badge(this.text, {this.color = RfColors.coral});
  final String text;
  final Color color;

  @override
  Widget build(BuildContext context) => Container(
        constraints: const BoxConstraints(minWidth: 16, minHeight: 16),
        padding: const EdgeInsets.symmetric(horizontal: 4),
        decoration: BoxDecoration(color: color, borderRadius: BorderRadius.circular(8)),
        alignment: Alignment.center,
        child: Text(text, style: RfType.body(size: 10, weight: FontWeight.w700, color: RfColors.ink)),
      );
}

// ---------------------------------------------------------------- sync

class _SyncButton extends ConsumerWidget {
  const _SyncButton({this.navigatorContext});
  final BuildContext? Function()? navigatorContext;

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final online = ref.watch(connectivityProvider.select((c) => c.online));
    final phase = ref.watch(syncEngineProvider.select((s) => s.phase));
    final unsent = ref.watch(unsentSyncProvider);
    final st = topBarSyncState(online: online, phase: phase, unsent: unsent);
    final (icon, color, labelKey) = switch (st) {
      TopBarSync.synced => (Icons.cloud_done_outlined, RfColors.lime, 'topbar_synced'),
      TopBarSync.pending => (Icons.cloud_upload_outlined, RfColors.cyan, 'topbar_pending'),
      TopBarSync.syncing => (Icons.cloud_sync_outlined, RfColors.cyan, 'topbar_syncing'),
      TopBarSync.offline => (Icons.cloud_off_outlined, RfColors.amber, 'topbar_offline'),
      TopBarSync.error => (Icons.cloud_off_outlined, RfColors.errorText, 'topbar_error'),
    };
    final label = st == TopBarSync.pending ? context.tr(labelKey, {'n': unsent}) : context.tr(labelKey);
    final showCount = unsent > 0 && st != TopBarSync.synced;
    return _IconTap(
      label: label,
      onTap: () => _showSyncSheet(navigatorContext?.call() ?? context, label),
      child: Stack(
        clipBehavior: Clip.none,
        alignment: Alignment.center,
        children: [
          Icon(icon, color: color, size: 26),
          if (showCount)
            Positioned(right: -8, top: -8, child: _Badge(unsent > 99 ? '99+' : '$unsent', color: RfColors.amber)),
        ],
      ),
    );
  }

  void _showSyncSheet(BuildContext context, String status) {
    showModalBottomSheet<void>(
      context: context,
      backgroundColor: RfColors.panel,
      builder: (c) => Consumer(builder: (c, ref, _) {
        final sync = ref.watch(syncEngineProvider);
        final last = sync.lastSyncAt;
        final lang = c.lang;
        final busy = sync.phase == SyncPhase.syncing;
        return SafeArea(
          child: Padding(
            padding: const EdgeInsets.all(RfSpace.gutter),
            child: Column(
              mainAxisSize: MainAxisSize.min,
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Text(status, style: RfType.title(size: 18, color: RfColors.text)),
                const SizedBox(height: 6),
                Text(
                  last == null
                      ? c.tr('topbar_never_synced')
                      : c.tr('topbar_last_sync',
                          {'date': Fmt.date(Dates.ymd(last.toLocal()), lang), 'time': Fmt.time(last, lang)}),
                  style: RfType.body(size: 14, color: RfColors.textMuted),
                ),
                const SizedBox(height: RfSpace.gap),
                PillButton(
                  label: c.tr('sync_now'),
                  kind: PillKind.outline,
                  expand: true,
                  busy: busy,
                  onPressed: busy ? null : () => ref.read(syncEngineProvider).sync(manual: true),
                ),
              ],
            ),
          ),
        );
      }),
    );
  }
}

// ---------------------------------------------------------------- bell

/// Reminders due today or late and not done, plus open alerts; the bell opens the existing screens.
class _BellButton extends ConsumerWidget {
  const _BellButton({required this.onNavigate});
  final void Function(String path) onNavigate;

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final reminders = ref.watch(remindersProvider).valueOrNull ?? const [];
    final alerts = ref.watch(alertsProvider).valueOrNull ?? const [];
    final due = reminders.where((r) => r.status == 'en_retard' || r.status == 'aujourdhui').length;
    final open = alerts.where((a) => a['status'] == 'ouverte').length;
    final n = due + open;
    final label = n == 0 ? context.tr('topbar_notifs_none') : context.tr('topbar_notifs', {'n': n});
    return _IconTap(
      label: label,
      // Reminders screen first; alerts when only alerts are waiting.
      onTap: () => onNavigate(due == 0 && open > 0 ? '/alerts' : '/health'),
      child: Stack(
        clipBehavior: Clip.none,
        alignment: Alignment.center,
        children: [
          const Icon(Icons.notifications_none, color: RfColors.text, size: 26),
          if (n > 0) Positioned(right: -6, top: -6, child: _Badge(n > 99 ? '99+' : '$n')),
        ],
      ),
    );
  }
}

// ---------------------------------------------------------------- avatar

class _AvatarButton extends ConsumerWidget {
  const _AvatarButton({required this.onNavigate, this.navigatorContext});
  final void Function(String path) onNavigate;
  final BuildContext? Function()? navigatorContext;

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final name = ref.watch(sessionProvider.select((s) => s.name));
    final initials = initialsOf(name);
    final who = (name ?? '').trim();
    return _IconTap(
      label: who.isEmpty ? context.tr('topbar_account') : context.tr('topbar_account_of', {'name': who}),
      onTap: () => _openMenu(navigatorContext?.call() ?? context, ref),
      child: Container(
        width: 34,
        height: 34,
        decoration: const BoxDecoration(color: RfColors.lime, shape: BoxShape.circle),
        alignment: Alignment.center,
        child: initials.isEmpty
            ? const Icon(Icons.person, color: RfColors.ink, size: 20)
            : Text(initials, style: RfType.title(size: 14, color: RfColors.ink)),
      ),
    );
  }

  Future<void> _openMenu(BuildContext context, WidgetRef ref) async {
    final session = ref.read(sessionProvider);
    final contact = maskContact(session.phone);
    final name = (session.name ?? '').trim();
    final choice = await showModalBottomSheet<String>(
      context: context,
      backgroundColor: RfColors.panel,
      builder: (c) => SafeArea(
        child: Column(
          mainAxisSize: MainAxisSize.min,
          children: [
            Padding(
              padding: const EdgeInsets.fromLTRB(RfSpace.gutter, RfSpace.gutter, RfSpace.gutter, 8),
              child: Align(
                alignment: Alignment.centerLeft,
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    Text(name.isEmpty ? c.tr('topbar_account') : name,
                        style: RfType.title(size: 18, color: RfColors.text)),
                    if (contact.isNotEmpty) Text(contact, style: RfType.body(size: 13, color: RfColors.textMuted)),
                  ],
                ),
              ),
            ),
            _MenuRow(Icons.settings_outlined, c.tr('topbar_my_account'), () => Navigator.pop(c, '/settings')),
            _MenuRow(Icons.workspace_premium_outlined, c.tr('plans'), () => Navigator.pop(c, '/subscription')),
            _MenuRow(Icons.logout, c.tr('logout'), () => Navigator.pop(c, 'logout'), color: RfColors.errorText),
          ],
        ),
      ),
    );
    if (choice == null || !context.mounted) return;
    if (choice == 'logout') {
      await SettingsScreen.logout(context, ref);
    } else {
      onNavigate(choice);
    }
  }
}

class _MenuRow extends StatelessWidget {
  const _MenuRow(this.icon, this.label, this.onTap, {this.color = RfColors.text});
  final IconData icon;
  final String label;
  final VoidCallback onTap;
  final Color color;

  @override
  Widget build(BuildContext context) => InkWell(
        onTap: onTap,
        child: ConstrainedBox(
          constraints: const BoxConstraints(minHeight: RfSpace.minTouch),
          child: Padding(
            padding: const EdgeInsets.symmetric(horizontal: RfSpace.gutter, vertical: 8),
            child: Row(children: [
              Icon(icon, color: color, size: 22),
              const SizedBox(width: 14),
              Expanded(child: Text(label, style: RfType.body(size: 15, color: color))),
            ]),
          ),
        ),
      );
}
