import 'dart:async';

import 'package:flutter/material.dart';

import '../entitlements/read_only_events.dart';
import '../i18n/strings.dart';

/// Shows each new refused write (task 5, ME-01): by default a snack bar with [ReadOnlyEvent.messageKey]
/// (« Vos donnees restent visibles. Payez pour continuer a saisir. »); [onEvent] replaces it (banner, dialog with
/// « Payer » / « Demarrer mon essai »). Place it once, under the Scaffold of the shell.
class ReadOnlyListener extends StatefulWidget {
  const ReadOnlyListener({super.key, required this.events, required this.child, this.onEvent});

  final ReadOnlyEvents events;
  final Widget child;
  final void Function(BuildContext context, ReadOnlyEvent event)? onEvent;

  @override
  State<ReadOnlyListener> createState() => _ReadOnlyListenerState();
}

class _ReadOnlyListenerState extends State<ReadOnlyListener> {
  StreamSubscription<ReadOnlyEvent>? _sub;

  @override
  void initState() {
    super.initState();
    _subscribe();
  }

  @override
  void didUpdateWidget(ReadOnlyListener old) {
    super.didUpdateWidget(old);
    if (!identical(old.events, widget.events)) {
      _sub?.cancel();
      _subscribe();
    }
  }

  void _subscribe() => _sub = widget.events.events.listen(_show);

  void _show(ReadOnlyEvent e) {
    if (!mounted) return;
    final custom = widget.onEvent;
    if (custom != null) {
      custom(context, e);
      return;
    }
    ScaffoldMessenger.maybeOf(context)
      ?..hideCurrentSnackBar()
      ..showSnackBar(SnackBar(content: Text(context.tr(e.messageKey))));
  }

  @override
  void dispose() {
    _sub?.cancel();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) => widget.child;
}
