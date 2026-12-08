import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../core/data/models.dart';
import '../../core/data/providers.dart';
import '../../core/i18n/strings.dart';
import '../../core/theme/tokens.dart';
import '../access/access.dart';
import '../access/access_strings.dart';
import '../economy/sales_screen.dart';

/// End-of-life actions of a subject (EF-CHE-01 « archiver », RG-CAN-02 « ceder »). Status values are those of the data
/// model (dossier 03: batch `terminee`, dog `cede`); the change goes through the socle repository (write gate, outbox,
/// sync). Q-MOBFIN-E03: « Archiver » a batch = status `terminee`; a dog has no archive state yet.

/// Batch status set by « Archiver » (Q-MOBFIN-E03).
const String kBatchArchivedStatus = 'terminee';

/// Dog status set by « Ceder » (RG-CAN-02, dossier 03 `dog_status`).
const String kDogTransferredStatus = 'cede';

Future<bool> _confirm(BuildContext context, String title, String body, String action) async {
  final ok = await showDialog<bool>(
    context: context,
    builder: (c) => AlertDialog(
      title: Text(title),
      content: Text(body),
      actions: [
        TextButton(
          style: TextButton.styleFrom(minimumSize: const Size(RfSpace.minTouch, RfSpace.minTouch)),
          onPressed: () => Navigator.pop(c, false),
          child: Text(c.tr('cancel')),
        ),
        TextButton(
          style: TextButton.styleFrom(minimumSize: const Size(RfSpace.minTouch, RfSpace.minTouch)),
          onPressed: () => Navigator.pop(c, true),
          child: Text(action),
        ),
      ],
    ),
  );
  return ok ?? false;
}

/// « Archiver » a batch (E14): confirmation, then status `terminee`. Returns true when saved.
Future<bool> archiveBatch(BuildContext context, WidgetRef ref, Batch b) async {
  final ok = await _confirm(
    context,
    context.trM('archive_batch_title', {'name': b.name}),
    context.trM('archive_batch_body'),
    context.trM('archive_cta'),
  );
  if (!ok || !context.mounted) return false;
  final messenger = ScaffoldMessenger.of(context);
  final done = context.trM('archive_done');
  final saved = await guardWrite(
      context, () => ref.read(repositoryProvider).saveSubject('batch', {...b.data, 'status': kBatchArchivedStatus}));
  if (saved) messenger.showSnackBar(SnackBar(content: Text(done)));
  return saved;
}

/// « Ceder » a dog (E30, RG-CAN-02): confirmation, then the sale form of this dog; the status `cede` is written with
/// the sale (abandoning the sale changes nothing). Returns true when the sale (and the status) were saved.
Future<bool> transferDog(BuildContext context, WidgetRef ref, Dog d) async {
  final ok = await _confirm(
    context,
    context.trM('transfer_dog_title', {'name': d.name}),
    context.trM('transfer_dog_body'),
    context.trM('transfer_cta'),
  );
  if (!ok || !context.mounted) return false;
  await Navigator.of(context, rootNavigator: true).push(MaterialPageRoute<void>(
    builder: (_) => SaleFormScreen(subjectRef: 'dog:${d.id}', transferDogId: d.id),
  ));
  final row = await ref.read(localDbProvider).get('dogs', d.id);
  return row?['status'] == kDogTransferredStatus;
}
