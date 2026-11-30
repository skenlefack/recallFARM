import 'models.dart';

/// Organisation roles without any right on stock, sales and expenses (dossier 01 §3.2: the vétérinaire reads
/// and records acts only). The server enforces it (403); the app does not offer what would be refused.
const Set<String> kRolesWithoutFinance = {'veterinaire'};

/// Can the user write stock movements, sales and expenses on [farm]? The owner (or a farm created on this
/// phone, owner not known yet) can; otherwise it depends on the role of the user's membership in the farm's
/// organisation (`/me` memberships). Unknown: allowed, the server decides.
bool canWriteFinance(Farm? farm, {required String? userId, required List<Map<String, dynamic>> memberships}) {
  if (farm == null) return true;
  final owner = farm.ownerId;
  if (owner == null || owner == userId) return true;
  final org = farm.organisationId;
  for (final m in memberships) {
    if (org != null && m['organisation_id']?.toString() == org && kRolesWithoutFinance.contains(m['role']?.toString())) {
      return false;
    }
  }
  return true;
}
