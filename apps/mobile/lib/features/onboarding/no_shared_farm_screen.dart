import 'package:flutter/material.dart';
import 'package:go_router/go_router.dart';

import '../../core/i18n/strings.dart';
import '../../core/theme/tokens.dart';
import '../../core/theme/typography.dart';
import '../../core/widgets/common.dart';

/// An agent or a vétérinaire with no farm shared with them (none yet, or the last one was withdrawn, D3):
/// a clear empty state, Settings and My data, never « create a farm » (reserved to accounts without such a
/// membership). The farm appears by itself after a sync once an owner shares it.
class NoSharedFarmScreen extends StatelessWidget {
  const NoSharedFarmScreen({super.key});

  @override
  Widget build(BuildContext context) {
    return Scaffold(
      body: SafeArea(
        child: Center(
          child: SingleChildScrollView(
            padding: const EdgeInsets.symmetric(horizontal: RfSpace.gutter, vertical: 24),
            child: Column(
              mainAxisSize: MainAxisSize.min,
              children: [
                const ExcludeSemantics(child: Icon(Icons.agriculture_outlined, size: 48, color: RfColors.textMuted)),
                const SizedBox(height: 16),
                Semantics(
                  header: true,
                  child: Text(context.tr('no_shared_farm_title'),
                      textAlign: TextAlign.center, style: RfType.body(size: 18, weight: FontWeight.w600, color: RfColors.text)),
                ),
                const SizedBox(height: 10),
                Text(context.tr('no_shared_farm_body'),
                    textAlign: TextAlign.center, style: RfType.body(size: 14, color: RfColors.textMuted, height: 1.5)),
                const SizedBox(height: 24),
                PillButton(label: context.tr('settings'), expand: true, onPressed: () => context.push('/settings')),
                const SizedBox(height: 12),
                PillButton(
                    label: context.tr('my_data'), kind: PillKind.outline, expand: true, onPressed: () => context.push('/my-data')),
              ],
            ),
          ),
        ),
      ),
    );
  }
}
