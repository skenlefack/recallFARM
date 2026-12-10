import 'package:flutter/widgets.dart';

/// Tells screens (see [ScreenHeader]) that the global bar already carries the back button.
class RfTopBarScope extends InheritedWidget {
  const RfTopBarScope({super.key, required this.hasBack, required super.child});
  final bool hasBack;

  static bool hasBackIn(BuildContext context) =>
      context.dependOnInheritedWidgetOfExactType<RfTopBarScope>()?.hasBack ?? false;

  @override
  bool updateShouldNotify(RfTopBarScope old) => old.hasBack != hasBack;
}
