import '../core/util/dates.dart';

/// The business day (`Dates.today()`, country time zone) as a local date for `showDatePicker`: the pickers of
/// the farmer's forms never use the device clock, which can be a day ahead around midnight (Q-PAR-SPEC-04,
/// Q-SYNC-05). An act proposed for "tomorrow" would count as future and give no validity (ENGINES.md section 5.3).
DateTime businessDay() => Dates.toLocal(Dates.today())!;
