import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';
import 'package:url_launcher/url_launcher.dart';

import '../config/app_config.dart';
import '../data/providers.dart';
import '../i18n/strings.dart';
import '../theme/tokens.dart';
import '../theme/typography.dart';
import '../widgets/common.dart';
import 'app_version.dart';

export 'version_gate.dart' show updateRequiredPath;

/// Opens the store or download page; false when it could not be opened.
typedef UrlOpener = Future<bool> Function(Uri uri);

Future<bool> _openExternal(Uri uri) => launchUrl(uri, mode: LaunchMode.externalApplication);

/// « Mettez à jour RecallFarm » (MS-05): shown when the server refuses this
/// version (426). Pushed ON TOP of the current screen, so a form being filled is
/// still there after « Plus tard »; what is queued stays in the local database
/// and leaves after the update. Nothing here deletes or rejects anything.
class UpdateRequiredScreen extends ConsumerWidget {
  const UpdateRequiredScreen({super.key, this.openUrl = _openExternal});

  final UrlOpener openUrl;

  void _later(BuildContext context, WidgetRef ref) {
    ref.read(versionGateProvider).dismiss();
    final router = GoRouter.of(context);
    if (router.canPop()) {
      router.pop();
    } else {
      router.go('/home');
    }
  }

  Future<void> _update(BuildContext context, WidgetRef ref) async {
    final messenger = ScaffoldMessenger.maybeOf(context);
    final failed = context.tr('update_link_failed');
    final url = Uri.tryParse(ref.read(versionGateProvider).updateUrl ?? AppConfig.updateUrl);
    var opened = false;
    if (url != null && (url.scheme == 'https' || url.scheme == 'market')) {
      try {
        opened = await openUrl(url);
      } on Exception catch (e) {
        debugPrint('update link: $e');
        opened = false;
      }
    }
    if (!opened) messenger?.showSnackBar(SnackBar(content: Text(failed)));
  }

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final gate = ref.watch(versionGateProvider);
    final pending = ref.watch(unsentSyncProvider); // held entries included (revue B1)
    return ListenableBuilder(listenable: gate, builder: (context, _) => _body(context, ref, gate.minVersion, pending));
  }

  Widget _body(BuildContext context, WidgetRef ref, String? min, int pending) {
    return PopScope(
      // System back = « Plus tard » (the gate is not shown again during this run).
      onPopInvokedWithResult: (didPop, _) {
        if (didPop) ref.read(versionGateProvider).dismiss();
      },
      child: Scaffold(
        body: SafeArea(
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.stretch,
            children: [
              Expanded(
                child: SingleChildScrollView(
                  padding: const EdgeInsets.fromLTRB(RfSpace.gutter, 24, RfSpace.gutter, 12),
                  child: Column(
                    crossAxisAlignment: CrossAxisAlignment.stretch,
                    children: [
                      const ExcludeSemantics(child: Icon(Icons.system_update_outlined, size: 40, color: RfColors.lime)),
                      const SizedBox(height: 12),
                      Semantics(
                        header: true,
                        child: Text(context.tr('update_title'),
                            textAlign: TextAlign.center, style: RfType.title(size: 22, color: RfColors.text)),
                      ),
                      const SizedBox(height: 10),
                      Text(context.tr('update_body'),
                          textAlign: TextAlign.center,
                          style: RfType.body(size: 14, color: RfColors.textMuted, height: 1.5)),
                      const SizedBox(height: 16),
                      Panel(
                        child: Column(
                          crossAxisAlignment: CrossAxisAlignment.start,
                          children: [
                            Text(context.tr('update_kept'),
                                style: RfType.body(size: 14, weight: FontWeight.w600, color: RfColors.text)),
                            if (pending > 0) ...[
                              const SizedBox(height: 6),
                              Text(context.tr(pending == 1 ? 'update_pending_one' : 'update_pending_many', {'n': pending}),
                                  style: RfType.body(size: 13, color: RfColors.textSoft)),
                            ],
                          ],
                        ),
                      ),
                      const SizedBox(height: 12),
                      Text(
                        min == null
                            ? context.tr('update_version_current', {'current': AppVersion.current})
                            : context.tr('update_versions', {'current': AppVersion.current, 'min': min}),
                        textAlign: TextAlign.center,
                        style: RfType.mono(size: 12, color: RfColors.textMuted),
                      ),
                      const SizedBox(height: 12),
                      Text(context.tr('update_later_hint'),
                          textAlign: TextAlign.center,
                          style: RfType.body(size: 12, color: RfColors.textMuted, height: 1.4)),
                    ],
                  ),
                ),
              ),
              // Actions always visible (360x640, text at 130 %): the text above scrolls.
              Padding(
                padding: const EdgeInsets.fromLTRB(RfSpace.gutter, 8, RfSpace.gutter, 16),
                child: Column(
                  mainAxisSize: MainAxisSize.min,
                  crossAxisAlignment: CrossAxisAlignment.stretch,
                  children: [
                    PillButton(label: context.tr('update_now'), expand: true, onPressed: () => _update(context, ref)),
                    const SizedBox(height: 10),
                    PillButton(
                      label: context.tr('update_later'),
                      kind: PillKind.outline,
                      expand: true,
                      onPressed: () => _later(context, ref),
                    ),
                  ],
                ),
              ),
            ],
          ),
        ),
      ),
    );
  }
}
