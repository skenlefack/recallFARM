import '../core/util/dates.dart';

/// The business day as a local date for `showDatePicker`. Today `Dates.today()` follows the device clock
/// (`Dates.clock = DateTime.now`): `businessDay()` shares that clock and does not yet apply the country time zone;
/// it will follow the pack's time zone with Q-PAR-SPEC-04 (see also Q-SYNC-05). Pickers use it, never
/// `DateTime.now()` directly, so that every business date of a form comes from one clock (an act dated after
/// `Dates.today()` counts as future and gives no validity, ENGINES.md section 5.3).
DateTime businessDay() => Dates.toLocal(Dates.today())!;

/// [d] limited to [first]..[last]: `showDatePicker` asserts when `initialDate` is outside its bounds (a stored
/// value older than `firstDate`, or later than `lastDate`).
DateTime inBounds(DateTime d, DateTime first, DateTime last) => d.isBefore(first) ? first : (d.isAfter(last) ? last : d);
