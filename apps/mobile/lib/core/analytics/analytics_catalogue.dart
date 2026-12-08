// Closed catalogue of usage events (EF-ANA-01, security review of 9c995af). Names aligned on `EVENT_CATALOGUE` of
// apps/api/src/analytics/analytics.service.ts (parity test: analytics_service_test.dart). Each event lists the
// ONLY props it may carry; a value is a short scalar: a value of a closed set, a bounded counter, or a boolean.
// Never an identifier, a name, a phone number, a place or free text: anything else is refused before recording.
// Nothing here is a species or a country (no business code in the props).

/// Rule of one prop.
sealed class PropRule {
  const PropRule();
  bool accepts(Object? value);
}

/// One value of a closed set.
final class OneOf extends PropRule {
  const OneOf(this.values);
  final Set<String> values;
  @override
  bool accepts(Object? value) => value is String && values.contains(value);
}

/// A whole number in `[min, max]`.
final class Counter extends PropRule {
  const Counter(this.max, {this.min = 0});
  final int min;
  final int max;
  @override
  bool accepts(Object? value) => value is int && value >= min && value <= max;
}

/// A short code matching [pattern] (screen ids such as `E50`): never free text.
final class Code extends PropRule {
  const Code(this.pattern);
  final String pattern;
  @override
  bool accepts(Object? value) => value is String && value.length <= 8 && RegExp(pattern).hasMatch(value);
}

/// True or false.
final class Flag extends PropRule {
  const Flag();
  @override
  bool accepts(Object? value) => value is bool;
}

const _offline = {'offline': Flag()};

/// The events the phone may send, with their allowed props.
enum AnalyticsEvent {
  screenView('screen_view', {'screen': Code(r'^E[0-9]{2}$')}),
  reminderConfirmed('reminder_confirmed', {
    'channel': OneOf({'app', 'notification', 'sms', 'ussd', 'whatsapp', 'voix'}),
    'offline': Flag(),
  }),
  reminderSnoozed('reminder_snoozed', {'days': Counter(60)}),
  login('login', {'method': OneOf({'password', 'otp'})}),
  signup('signup', {}),
  animalAdded('animal_added', _offline),
  batchCreated('batch_created', _offline),
  healthEventCreated('health_event_created', _offline),
  saleRecorded('sale_recorded', _offline),
  syncCompleted('sync_completed', {
    'pushed': Counter(100000),
    'pulled': Counter(100000),
    'held': Counter(100000),
    'duration_ms': Counter(3600000),
  }),
  subscriptionStarted('subscription_started', {'trial': Flag()}),
  appOpened('app_opened', {'cold': Flag()}),
  appBackgrounded('app_backgrounded', {});

  const AnalyticsEvent(this.wireName, this.props);

  /// Name sent to the server (`AnalyticsEventDto.name`).
  final String wireName;

  /// Allowed props and their rule.
  final Map<String, PropRule> props;

  /// Null when [values] are allowed for this event, otherwise the first refused key (unknown key or bad value).
  String? refusedProp(Map<String, Object?> values) {
    for (final e in values.entries) {
      final rule = props[e.key];
      if (rule == null || !rule.accepts(e.value)) return e.key;
    }
    return null;
  }
}
