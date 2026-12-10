import 'dart:async';
import 'dart:convert';
import 'dart:math';

import 'package:flutter/foundation.dart' show debugPrint, visibleForTesting;
import 'package:flutter_secure_storage/flutter_secure_storage.dart';
import 'package:path/path.dart' as p;
import 'package:sqflite_sqlcipher/sqflite.dart';

import '../util/dates.dart';
import '../util/temp_files.dart';
import '../util/ids.dart';

/// Synced entities of the MVP (MVP-SCOPE §4 « Synchronisation »), in dependency
/// order: parents before children (dossier 03 §11). Push sorts by this rank.
const List<String> kSyncedEntities = [
  'farms',
  'batches',
  'dogs',
  'daily_logs',
  'health_events',
  'tasks',
  'stock_movements',
  'sales',
  'expenses',
  'reminders', // pull only
  'alerts', // pull only
];

const Set<String> kPullOnlyEntities = {'reminders', 'alerts'};

/// Derived aggregates are never pushed (RG-SYN-01 / RG-MDD-02).
const Map<String, Set<String>> kDerivedFields = {
  'batches': {'current_count'},
  'dogs': {'rabies_status', 'rabies_valid_until', 'inbreeding_coef', 'inbreeding_complete'},
  'sales': {'amount', 'amount_minor'},
};

/// Local fields a derived field is computed from (server side). While one of
/// them is edited and unsent, the server value of the derived field (computed
/// from the old value) is not merged from a push acknowledgement.
const Map<String, Set<String>> kDerivedSources = {
  'sales': {'quantity', 'unit_price', 'unit_price_minor'},
};

/// kv key of the local reminder overrides (snooze, cancel), keyed `<subjectId>:<step>` (FarmRepository).
const String kReminderOverridesKey = 'reminder_overrides';

/// Local-only bookkeeping keys never sent to the server.
const Set<String> kLocalOnlyFields = {'_local'};

int entityRank(String entity) {
  final i = kSyncedEntities.indexOf(entity);
  return i < 0 ? 999 : i;
}

/// A server row to apply locally (pull).
class RemoteRow {
  RemoteRow(this.table, this.data, {required this.syncVersion, this.deleted = false});
  final String table;
  final Map<String, dynamic> data;
  final int syncVersion;
  final bool deleted;
}

/// Server acknowledgement of a pushed change.
class PushAck {
  PushAck(this.entity, this.id, this.pushedRev, this.syncVersion, {this.serverData});
  final String entity;
  final String id;
  final int pushedRev;
  final int syncVersion;
  final Map<String, dynamic>? serverData;
}

class OutboxEntry {
  OutboxEntry({
    required this.seq,
    required this.entity,
    required this.entityId,
    required this.op,
    required this.clientRev,
    required this.payload,
    required this.attempts,
    required this.status,
    this.lastError,
  });

  factory OutboxEntry.fromRow(Map<String, Object?> r) => OutboxEntry(
        seq: r['seq'] as int,
        entity: r['entity'] as String,
        entityId: r['entity_id'] as String,
        op: r['op'] as String,
        clientRev: r['client_rev'] as int,
        payload: r['payload'] == null
            ? const {}
            : Map<String, dynamic>.from(jsonDecode(r['payload'] as String) as Map),
        attempts: r['attempts'] as int,
        status: r['status'] as String,
        lastError: r['last_error'] as String?,
      );

  final int seq;

  /// Entity table name, or `_action` for a queued REST call.
  final String entity;
  final String entityId;

  /// `upsert` | `delete` | `call`
  final String op;
  final int clientRev;
  final Map<String, dynamic> payload;
  final int attempts;

  /// `pending` | `rejected` | `deleted` (refused for good: the owner deleted the row; never resent)
  final String status;
  final String? lastError;
}

/// Encrypted SQLite store (SQLCipher). One table per synced entity with the
/// common sync columns + a JSON `data` column; an `outbox` of pending writes;
/// a `kv` table; and the downloaded parameter packs.
class LocalDb {
  LocalDb._(this._db);

  final Database _db;
  final StreamController<String> _changes = StreamController<String>.broadcast();

  /// Emits the name of the table that changed.
  Stream<String> get changes => _changes.stream;

  static const _keyName = 'rf_db_key_v1';
  static const _dbName = 'recallfarm.db';
  static const _version = 1;

  /// Secure-storage marker telling how the database at [dbPath] is keyed.
  /// Value `raw`: SQLCipher raw key. Absent: legacy passphrase (before P0.1).
  @visibleForTesting
  static String keyModeMarker(String dbPath) => 'rf_db_key_mode_v1:${p.basename(dbPath)}';

  /// SQLCipher raw key literal (`x'<64 hex>'`) for the stored 256-bit key.
  /// A raw key skips SQLCipher's PBKDF2 (256 000 iterations) at every open:
  /// measured on a 2 GB emulator, 276 ms → 13 ms per cold start, more on low-end ARM.
  @visibleForTesting
  static String rawKey(String storedKey) =>
      "x'${base64Url.decode(storedKey).map((b) => b.toRadixString(16).padLeft(2, '0')).join()}'";

  /// Re-encrypts [db] with [rawKey]. Replaceable in tests to simulate a
  /// failure (disk full: SQLITE_FULL, app killed...).
  @visibleForTesting
  static Future<void> Function(Database db, String rawKey) rekey = defaultRekey;

  static Future<void> defaultRekey(Database db, String rawKey) => db.rawQuery('PRAGMA rekey = "$rawKey"');

  /// Timing hook of the startup steps (StartupTrace.step, set by `bootstrap()`); runs the body untimed by default, so
  /// that the database layer does not depend on the startup code.
  static Future<T> Function<T>(String step, Future<T> Function() body) trace = _untimed;

  static Future<T> _untimed<T>(String step, Future<T> Function() body) => body();

  /// One secret: from the startup snapshot when it holds it, otherwise read directly from the keystore (snapshot
  /// absent because `readAll` failed, or key missing from it). Absence from the snapshot is never taken as an answer.
  @visibleForTesting
  static Future<String?> readSecret(FlutterSecureStorage secure, Map<String, String>? secrets, String name) async {
    if (secrets != null && secrets.containsKey(name)) return secrets[name];
    return trace('db_secure_read', () => secure.read(key: name));
  }

  /// The database key. A new key is generated, and written, ONLY when no database file exists yet.
  ///
  /// When the database exists but the keystore says there is no key, nothing is written and a [StateError] is thrown
  /// (the startup screen offers "Réessayer"). flutter_secure_storage 9.2 silently falls back to plain
  /// SharedPreferences when EncryptedSharedPreferences fails to initialise: reads then return nothing without any
  /// exception. Writing a new key in that state would let its migration overwrite the real key at the next launch,
  /// and the database would be lost for good.
  @visibleForTesting
  static Future<String> resolveKey(FlutterSecureStorage secure, Map<String, String>? secrets,
      {required bool databaseExists}) async {
    final key = await readSecret(secure, secrets, _keyName);
    if (key != null) return key;
    if (databaseExists) {
      throw StateError('encrypted database present but its key is not readable from the keystore: nothing written');
    }
    final rnd = Random.secure();
    final fresh = base64Url.encode(List<int>.generate(32, (_) => rnd.nextInt(256)));
    await secure.write(key: _keyName, value: fresh);
    return fresh;
  }

  /// Opens the encrypted store. Key handling (dossier 04 §2, review B1):
  /// - new database: created with the raw key;
  /// - marker `raw`: opened with the raw key (falls back to the passphrase if
  ///   the marker is wrong);
  /// - legacy database (passphrase, before P0.1): opened with the passphrase,
  ///   then `PRAGMA rekey`. If the rekey fails, the app keeps working on the
  ///   passphrase connection and retries at the next launch.
  /// The marker is written only after a verification read succeeded with the
  /// raw key on a fresh connection. Every open uses `singleInstance: false`:
  /// sqflite would otherwise hand back an already-open connection without
  /// checking the key.
  ///
  /// [secrets]: keystore snapshot read once at startup (`readSecureSnapshot`), see [readSecret] and [resolveKey].
  static Future<LocalDb> open({FlutterSecureStorage? storage, String? path, Map<String, String>? secrets}) async {
    final secure = storage ?? const FlutterSecureStorage(aOptions: AndroidOptions(encryptedSharedPreferences: true));
    final dbPath = path ?? p.join(await getDatabasesPath(), _dbName);
    final exists = await databaseExists(dbPath);
    final passphrase = await resolveKey(secure, secrets, databaseExists: exists);
    final marker = keyModeMarker(dbPath);
    final raw = rawKey(passphrase);

    if (!exists) {
      final db = await _openVerified(dbPath, raw);
      if (db == null) throw StateError('cannot create the encrypted database');
      await secure.write(key: marker, value: 'raw');
      return LocalDb._(db);
    }

    if (await readSecret(secure, secrets, marker) == 'raw') {
      final db = await trace('db_sqlcipher_open', () => _openVerified(dbPath, raw));
      if (db != null) return LocalDb._(db);
      // Marker without a successful rekey (should not happen): treat as legacy.
      await secure.delete(key: marker);
    }

    final legacy = await _openVerified(dbPath, passphrase);
    if (legacy == null) {
      // Killed after the rekey but before the marker was saved: already raw.
      final db = await _openVerified(dbPath, raw);
      if (db == null) throw StateError('encrypted database: neither key opens it');
      await secure.write(key: marker, value: 'raw');
      return LocalDb._(db);
    }
    return LocalDb._(await _migrateToRawKey(legacy, dbPath, passphrase, raw, () => secure.write(key: marker, value: 'raw')));
  }

  /// Opens a NEW connection with [password] and proves it with a read;
  /// null when the key does not open the file (the connection is closed).
  static Future<Database?> _openVerified(String dbPath, String password) async {
    Database? db;
    try {
      db = await openDatabase(
        dbPath,
        password: password,
        version: _version,
        singleInstance: false,
        onCreate: (db, version) async => _createSchema(db),
      );
      await db.rawQuery('SELECT count(*) FROM sqlite_master');
      return db;
    } on DatabaseException {
      if (db != null && db.isOpen) await db.close();
      return null;
    }
  }

  /// Re-encrypts a legacy database with the raw key. On any failure the
  /// database stays on the passphrase (no data loss, no marker) and the rekey
  /// is retried at the next launch.
  static Future<Database> _migrateToRawKey(
      Database legacy, String dbPath, String passphrase, String raw, Future<void> Function() writeMarker) async {
    try {
      await rekey(legacy, raw);
    } on Exception catch (e) {
      // Only the type: the message of a failed PRAGMA rekey can contain the raw key (logcat, release too).
      debugPrint('LocalDb: rekey failed, keeping the passphrase until next launch (${e.runtimeType})');
      // Never keep writing on the connection whose rekey failed: SQLCipher may
      // already use the new key for its writes. Reopen with the key that
      // actually opens the file.
      if (legacy.isOpen) await legacy.close();
      final again = await _openVerified(dbPath, passphrase);
      if (again != null) return again;
      final rekeyed = await _openVerified(dbPath, raw);
      if (rekeyed == null) throw StateError('encrypted database: neither key opens it after a failed rekey');
      await writeMarker();
      return rekeyed;
    }
    await legacy.close();
    final check = await _openVerified(dbPath, raw);
    if (check != null) {
      await writeMarker();
      return check;
    }
    debugPrint('LocalDb: rekey reported success but the raw key does not open the file; passphrase kept');
    final back = await _openVerified(dbPath, passphrase);
    if (back == null) throw StateError('encrypted database: neither key opens it after rekey');
    return back;
  }

  /// Test seam: wraps an already-open database (e.g. sqflite_common_ffi) and
  /// creates the schema when empty.
  @visibleForTesting
  static Future<LocalDb> forTesting(Database db) async {
    final tables = await db.rawQuery("SELECT name FROM sqlite_master WHERE type='table' AND name='kv'");
    if (tables.isEmpty) await _createSchema(db);
    return LocalDb._(db);
  }

  static Future<void> _createSchema(Database db) async {
    final batch = db.batch();
    for (final t in kSyncedEntities) {
      batch.execute('''
        CREATE TABLE $t (
          id TEXT PRIMARY KEY,
          farm_id TEXT,
          subject_type TEXT,
          subject_id TEXT,
          date_key TEXT,
          data TEXT NOT NULL,
          created_at TEXT,
          updated_at TEXT,
          deleted_at TEXT,
          sync_version INTEGER NOT NULL DEFAULT 0,
          client_rev INTEGER NOT NULL DEFAULT 0,
          dirty INTEGER NOT NULL DEFAULT 0,
          dirty_fields TEXT
        )''');
      batch.execute('CREATE INDEX idx_${t}_farm ON $t(farm_id)');
      batch.execute('CREATE INDEX idx_${t}_subject ON $t(subject_id)');
    }
    batch.execute('''
      CREATE TABLE outbox (
        seq INTEGER PRIMARY KEY AUTOINCREMENT,
        entity TEXT NOT NULL,
        entity_id TEXT NOT NULL,
        op TEXT NOT NULL,
        client_rev INTEGER NOT NULL,
        payload TEXT,
        created_at TEXT NOT NULL,
        attempts INTEGER NOT NULL DEFAULT 0,
        status TEXT NOT NULL DEFAULT 'pending',
        last_error TEXT
      )''');
    batch.execute('CREATE UNIQUE INDEX idx_outbox_entity ON outbox(entity, entity_id)');
    batch.execute('CREATE TABLE kv (key TEXT PRIMARY KEY, value TEXT)');
    batch.execute('''
      CREATE TABLE param_packs (
        code TEXT NOT NULL,
        version TEXT NOT NULL,
        level TEXT,
        content TEXT NOT NULL,
        hash TEXT,
        signature TEXT,
        source TEXT NOT NULL,
        fetched_at TEXT,
        PRIMARY KEY (code, version)
      )''');
    await batch.commit(noResult: true);
  }

  Future<void> close() async {
    await _changes.close();
    await _db.close();
  }

  void _notify(String table) {
    if (!_changes.isClosed) _changes.add(table);
  }

  // ------------------------------------------------------------------ kv

  Future<String?> getKv(String key) async {
    final rows = await _db.query('kv', where: 'key = ?', whereArgs: [key], limit: 1);
    return rows.isEmpty ? null : rows.first['value'] as String?;
  }

  /// [notify] false: a cache key that no screen derives data from (e.g. `cert.<id>`) is written without bumping the global
  /// revision (`dbRevisionProvider`), otherwise a provider that fetches then caches would rebuild itself and loop.
  Future<void> setKv(String key, String? value, {bool notify = true}) async {
    if (value == null) {
      await _db.delete('kv', where: 'key = ?', whereArgs: [key]);
    } else {
      await _db.insert('kv', {'key': key, 'value': value}, conflictAlgorithm: ConflictAlgorithm.replace);
    }
    if (notify) _notify('kv');
  }

  /// Writes several kv keys in ONE transaction (null = delete): all or none.
  /// Deletes every kv key starting with [prefix] (obsolete keys of earlier versions); returns how many.
  Future<int> deleteKvPrefix(String prefix) async {
    final n = await _db.delete('kv', where: 'substr(key, 1, ?) = ?', whereArgs: [prefix.length, prefix]);
    return n;
  }

  Future<void> setKvAll(Map<String, String?> entries) async {
    await _db.transaction((txn) async {
      for (final e in entries.entries) {
        if (e.value == null) {
          await txn.delete('kv', where: 'key = ?', whereArgs: [e.key]);
        } else {
          await txn.insert('kv', {'key': e.key, 'value': e.value}, conflictAlgorithm: ConflictAlgorithm.replace);
        }
      }
    });
    _notify('kv');
  }

  Future<Map<String, dynamic>?> getKvJson(String key) async {
    final v = await getKv(key);
    if (v == null) return null;
    final decoded = jsonDecode(v);
    return decoded is Map ? Map<String, dynamic>.from(decoded) : null;
  }

  Future<void> setKvJson(String key, Object? value, {bool notify = true}) =>
      setKv(key, value == null ? null : jsonEncode(value), notify: notify);

  // ------------------------------------------------------------------ entities

  static Map<String, Object?> _columns(String table, Map<String, dynamic> data) {
    String? str(Object? v) => v?.toString();
    final local = data['_local'];
    final localFarm = local is Map ? local['farm_id'] : null;
    return {
      'farm_id': table == 'farms' ? str(data['id']) : str(data['farm_id'] ?? localFarm),
      'subject_type': str(data['subject_type']),
      'subject_id': str(data['subject_id']),
      'date_key': str(data['log_date'] ??
          data['event_date'] ??
          data['due_date'] ??
          data['sale_date'] ??
          data['expense_date'] ??
          data['movement_date'] ??
          data['start_date'] ??
          data['opened_at']),
    };
  }

  static Map<String, dynamic> _decode(Map<String, Object?> row) {
    final data = Map<String, dynamic>.from(jsonDecode(row['data'] as String) as Map);
    data['id'] = row['id'];
    data['sync_version'] = row['sync_version'];
    data['client_rev'] = row['client_rev'];
    data['deleted_at'] = row['deleted_at'];
    data['_dirty'] = (row['dirty'] as int? ?? 0) == 1;
    return data;
  }

  Future<Map<String, dynamic>?> get(String table, String id) async {
    final rows = await _db.query(table, where: 'id = ?', whereArgs: [id], limit: 1);
    return rows.isEmpty ? null : _decode(rows.first);
  }

  Future<List<Map<String, dynamic>>> list(
    String table, {
    String? farmId,
    String? subjectId,
    String? dateFrom,
    String? dateTo,
    bool includeDeleted = false,
    String orderBy = 'date_key DESC, updated_at DESC',
    int? limit,
  }) async {
    final where = <String>[];
    final args = <Object?>[];
    if (farmId != null) {
      where.add('farm_id = ?');
      args.add(farmId);
    }
    if (subjectId != null) {
      where.add('subject_id = ?');
      args.add(subjectId);
    }
    if (dateFrom != null) {
      where.add('date_key >= ?');
      args.add(dateFrom);
    }
    if (dateTo != null) {
      where.add('date_key <= ?');
      args.add(dateTo);
    }
    if (!includeDeleted) where.add('deleted_at IS NULL');
    final rows = await _db.query(
      table,
      where: where.isEmpty ? null : where.join(' AND '),
      whereArgs: args.isEmpty ? null : args,
      orderBy: orderBy,
      limit: limit,
    );
    return rows.map(_decode).toList();
  }

  static Map<String, dynamic> _clean(Map<String, dynamic> data) {
    final out = Map<String, dynamic>.from(data);
    out.remove('_dirty');
    out.remove('sync_version');
    out.remove('client_rev');
    return out;
  }

  /// Local write (create or update): bumps `client_rev`, marks dirty fields and
  /// enqueues an `upsert` in the outbox — all in one transaction.
  Future<Map<String, dynamic>> saveLocal(String table, Map<String, dynamic> input) async {
    final now = Dates.nowIso();
    final id = (input['id'] ?? Ids.newId()).toString();
    late Map<String, dynamic> saved;
    await _db.transaction((txn) async {
      final rows = await txn.query(table, where: 'id = ?', whereArgs: [id], limit: 1);
      final existing = rows.isEmpty ? null : rows.first;
      final previous = existing == null
          ? <String, dynamic>{}
          : Map<String, dynamic>.from(jsonDecode(existing['data'] as String) as Map);
      final data = <String, dynamic>{...previous, ..._clean(input), 'id': id, 'updated_at': now};
      data.putIfAbsent('created_at', () => now);
      final changed = <String>{
        for (final k in data.keys)
          if (jsonEncode(previous[k]) != jsonEncode(data[k])) k
      };
      final prevDirty = existing?['dirty_fields'] == null
          ? <String>{}
          : (jsonDecode(existing!['dirty_fields'] as String) as List).cast<String>().toSet();
      final clientRev = ((existing?['client_rev'] as int?) ?? 0) + 1;
      final syncVersion = (existing?['sync_version'] as int?) ?? 0;
      final deletedAt = data['deleted_at'] as String?;
      await txn.insert(
        table,
        {
          'id': id,
          ..._columns(table, data),
          'data': jsonEncode(data),
          'created_at': data['created_at'],
          'updated_at': now,
          'deleted_at': deletedAt,
          'sync_version': syncVersion,
          'client_rev': clientRev,
          'dirty': 1,
          'dirty_fields': jsonEncode({...prevDirty, ...changed}.toList()),
        },
        conflictAlgorithm: ConflictAlgorithm.replace,
      );
      if (!kPullOnlyEntities.contains(table)) {
        await _enqueue(txn, table, id, deletedAt != null ? 'delete' : 'upsert', clientRev,
            _pushPayload(table, data));
      }
      saved = {...data, 'client_rev': clientRev, 'sync_version': syncVersion, '_dirty': true};
    });
    _notify(table);
    _notify('outbox');
    return saved;
  }

  /// Logical delete (RG-MDD-01).
  Future<void> deleteLocal(String table, String id) async {
    final existing = await get(table, id);
    if (existing == null) return;
    await saveLocal(table, {...existing, 'deleted_at': Dates.nowIso()});
  }

  static Map<String, dynamic> _pushPayload(String table, Map<String, dynamic> data) {
    final out = Map<String, dynamic>.from(data);
    for (final f in kDerivedFields[table] ?? const <String>{}) {
      out.remove(f);
    }
    for (final f in kLocalOnlyFields) {
      out.remove(f);
    }
    return out;
  }

  Future<void> _enqueue(Transaction txn, String entity, String entityId, String op, int clientRev,
      Map<String, dynamic> payload) async {
    await txn.delete('outbox', where: 'entity = ? AND entity_id = ?', whereArgs: [entity, entityId]);
    await txn.insert('outbox', {
      'entity': entity,
      'entity_id': entityId,
      'op': op,
      'client_rev': clientRev,
      'payload': jsonEncode(payload),
      'created_at': Dates.nowIso(),
      'attempts': 0,
      'status': 'pending',
    });
  }

  /// Queues a REST call to replay when online (e.g. reminder confirm, alert ack).
  Future<void> queueAction(String method, String path, [Map<String, dynamic>? body]) async {
    await _db.transaction((txn) async {
      await _enqueue(txn, '_action', Ids.newId(), 'call', 0, {
        'method': method,
        'path': path,
        if (body != null) 'body': body,
      });
    });
    _notify('outbox');
  }

  /// Writes the kv [key] (null = delete) AND queues a REST call in ONE transaction: both or neither
  /// (feat/P0-v5-mobile-ecrans-fix, contre-revue B1). The kv is written first; any failure while queueing
  /// rolls the kv back.
  Future<void> setKvAndQueueAction(String key, String? value, String method, String path,
      [Map<String, dynamic>? body]) async {
    await _db.transaction((txn) async {
      if (value == null) {
        await txn.delete('kv', where: 'key = ?', whereArgs: [key]);
      } else {
        await txn.insert('kv', {'key': key, 'value': value}, conflictAlgorithm: ConflictAlgorithm.replace);
      }
      await _enqueue(txn, '_action', Ids.newId(), 'call', 0, {
        'method': method,
        'path': path,
        if (body != null) 'body': body,
      });
    });
    _notify('kv');
    _notify('outbox');
  }

  /// Applies a server row. Dirty local fields win until pushed (the server then
  /// resolves per-field last-write-wins).
  Future<void> applyRemote(String table, Map<String, dynamic> remote,
      {required int syncVersion, bool deleted = false}) =>
      applyRemoteAll([RemoteRow(table, remote, syncVersion: syncVersion, deleted: deleted)]);

  /// Applies a page of server rows in ONE transaction: existing rows are read
  /// with `id IN (...)` and all writes go in one [Batch] — a pull of 500 changes
  /// costs a handful of platform-channel calls and one commit, not 1 000 calls
  /// and 500 commits (measured: integration_test/offline_sync_test.dart).
  Future<void> applyRemoteAll(List<RemoteRow> rows) async {
    if (rows.isEmpty) return;
    await _db.transaction((txn) async {
      final existing = <String, Map<String, Map<String, Object?>>>{};
      for (final table in {for (final r in rows) r.table}) {
        existing[table] =
            await _rowsById(txn, table, [for (final r in rows) if (r.table == table) r.data['id'].toString()]);
      }
      final batch = txn.batch();
      for (final r in rows) {
        final id = r.data['id'].toString();
        batch.insert(r.table, mergeRemote(r, existing[r.table]![id]), conflictAlgorithm: ConflictAlgorithm.replace);
        // A pulled change (or deletion) of an act invalidates its certificate cache: the QR and the validity were issued for
        // the act as it was (EF-VAC-06, revue M1). The next opening online fetches a new one.
        if (r.table == 'health_events') batch.delete('kv', where: 'key = ?', whereArgs: ['cert.$id']);
      }
      await batch.commit(noResult: true);
    });
    for (final t in {for (final r in rows) r.table}) {
      _notify(t);
    }
  }

  /// Local rows of [table] by id (chunks of 500: SQLite bound-variable limit).
  static Future<Map<String, Map<String, Object?>>> _rowsById(
      DatabaseExecutor db, String table, List<String> ids) async {
    final out = <String, Map<String, Object?>>{};
    final unique = ids.toSet().toList();
    for (var i = 0; i < unique.length; i += 500) {
      final chunk = unique.sublist(i, min(i + 500, unique.length));
      final marks = List.filled(chunk.length, '?').join(',');
      final rows = await db.query(table, where: 'id IN ($marks)', whereArgs: chunk);
      for (final row in rows) {
        out[row['id'] as String] = row;
      }
    }
    return out;
  }

  /// Row values for a server row. Dirty local fields win until pushed (the
  /// server then resolves per-field last-write-wins).
  @visibleForTesting
  static Map<String, Object?> mergeRemote(RemoteRow r, Map<String, Object?>? existing) {
    final table = r.table;
    final remote = r.data;
    final id = remote['id'].toString();
    final data = Map<String, dynamic>.from(_clean(remote));
    var dirty = 0;
    String? dirtyFields;
    var clientRev = (remote['client_rev'] as num?)?.toInt() ?? 0;
    if (existing != null && (existing['dirty'] as int? ?? 0) == 1) {
      final local = Map<String, dynamic>.from(jsonDecode(existing['data'] as String) as Map);
      final fields = existing['dirty_fields'] == null
          ? <String>[]
          : (jsonDecode(existing['dirty_fields'] as String) as List).cast<String>();
      for (final f in fields) {
        if (local.containsKey(f)) data[f] = local[f];
      }
      dirty = 1;
      dirtyFields = existing['dirty_fields'] as String?;
      clientRev = existing['client_rev'] as int? ?? clientRev;
    }
    // Rule: a locally confirmed reminder wins over `manque`/`envoye`.
    if (table == 'reminders' && existing != null) {
      final local = jsonDecode(existing['data'] as String) as Map;
      if (local['status'] == 'confirme' && (data['status'] == 'manque' || data['status'] == 'envoye')) {
        data['status'] = 'confirme';
      }
    }
    final deletedAt =
        r.deleted ? (data['deleted_at'] ?? Dates.nowIso()).toString() : data['deleted_at'] as String?;
    data['deleted_at'] = deletedAt;
    return {
      'id': id,
      ..._columns(table, data),
      'data': jsonEncode(data),
      'created_at': data['created_at']?.toString(),
      'updated_at': data['updated_at']?.toString(),
      'deleted_at': deletedAt,
      'sync_version': r.syncVersion,
      'client_rev': clientRev,
      'dirty': dirty,
      'dirty_fields': dirtyFields,
    };
  }

  /// Marks a pushed change as applied. Only clears the dirty flag when no newer
  /// local edit happened meanwhile.
  Future<void> markPushed(String entity, String id, int pushedRev, int syncVersion,
      {Map<String, dynamic>? serverData}) =>
      markPushedAll([PushAck(entity, id, pushedRev, syncVersion, serverData: serverData)]);

  /// Acknowledges a whole push batch in ONE transaction and one [Batch]
  /// (see [applyRemoteAll]).
  Future<void> markPushedAll(List<PushAck> acks) async {
    if (acks.isEmpty) return;
    await _db.transaction((txn) async {
      final existing = <String, Map<String, Map<String, Object?>>>{};
      for (final entity in {for (final a in acks) a.entity}) {
        if (entity == '_action') continue;
        existing[entity] = await _rowsById(txn, entity, [for (final a in acks) if (a.entity == entity) a.id]);
      }
      final batch = txn.batch();
      for (final a in acks) {
        final row = existing[a.entity]?[a.id];
        if (row != null) {
          final currentRev = row['client_rev'] as int? ?? 0;
          final values = <String, Object?>{'sync_version': a.syncVersion};
          final newer = currentRev > a.pushedRev; // edited while the push was in flight
          if (!newer) {
            values['dirty'] = 0;
            values['dirty_fields'] = null;
          }
          final serverData = a.serverData;
          if (serverData != null) {
            // The pull skips this version (acknowledged): merge the server fields now.
            // A field edited during the push keeps the local value until its own push
            // (same rule as mergeRemote), money column included (`x_minor` of `x`).
            final dirty = newer && row['dirty_fields'] != null
                ? (jsonDecode(row['dirty_fields'] as String) as List).cast<String>().toSet()
                : const <String>{};
            // created_at is server-owned (never pushed): the server value always wins.
            String base(String k) => k.endsWith('_minor') ? k.substring(0, k.length - 6) : k;
            final staleDerived = (kDerivedSources[a.entity] ?? const <String>{}).any(dirty.contains);
            bool edited(String k) =>
                k != 'created_at' &&
                (dirty.contains(k) ||
                    dirty.contains(base(k)) ||
                    (staleDerived && (kDerivedFields[a.entity] ?? const <String>{}).contains(base(k))));
            final merged = <String, dynamic>{
              ...Map<String, dynamic>.from(jsonDecode(row['data'] as String) as Map),
              for (final e in _clean(serverData).entries)
                if (!edited(e.key)) e.key: e.value,
            };
            values['data'] = jsonEncode(merged);
            values.addAll(_columns(a.entity, merged));
            for (final k in const ['created_at', 'updated_at']) {
              if (merged[k] != null && !edited(k)) values[k] = merged[k].toString();
            }
          }
          batch.update(a.entity, values, where: 'id = ?', whereArgs: [a.id]);
        }
        batch.delete('outbox',
            where: 'entity = ? AND entity_id = ? AND client_rev <= ?', whereArgs: [a.entity, a.id, a.pushedRev]);
      }
      await batch.commit(noResult: true);
    });
    for (final e in {for (final a in acks) a.entity}) {
      _notify(e);
    }
    _notify('outbox');
  }

  /// Raw stored row (columns, not the decoded data), for tests.
  @visibleForTesting
  Future<Map<String, Object?>> rawRowForTesting(String table, String id) async =>
      (await _db.query(table, where: 'id = ?', whereArgs: [id], limit: 1)).single;

  /// Physically removes a local row without queuing anything (used when the
  /// server merged our record into another id, e.g. daily_logs uniqueness).
  Future<void> removeLocalRow(String table, String id) async {
    await _db.delete(table, where: 'id = ?', whereArgs: [id]);
    await _db.delete('outbox', where: 'entity = ? AND entity_id = ?', whereArgs: [table, id]);
    _notify(table);
    _notify('outbox');
  }

  Future<void> markRejected(int seq, String error) async {
    await _db.update('outbox', {'status': 'rejected', 'last_error': error},
        where: 'seq = ?', whereArgs: [seq]);
    _notify('outbox');
  }

  Future<void> markAttempt(int seq, String? error) async {
    await _db.rawUpdate(
        'UPDATE outbox SET attempts = attempts + 1, last_error = ? WHERE seq = ?', [error, seq]);
  }

  Future<void> removeOutbox(int seq) async {
    await _db.delete('outbox', where: 'seq = ?', whereArgs: [seq]);
    _notify('outbox');
  }

  Future<void> retryRejected() async {
    await _db.update('outbox', {'status': 'pending', 'attempts': 0}, where: "status = 'rejected'");
    _notify('outbox');
  }

  /// Pending entity changes sorted parents-first, then by sequence.
  Future<List<OutboxEntry>> pendingChanges() async {
    final rows = await _db.query('outbox',
        where: "status = 'pending' AND entity != '_action'", orderBy: 'seq ASC');
    final list = rows.map(OutboxEntry.fromRow).toList();
    list.sort((a, b) {
      final r = entityRank(a.entity).compareTo(entityRank(b.entity));
      return r != 0 ? r : a.seq.compareTo(b.seq);
    });
    return list;
  }

  Future<List<OutboxEntry>> pendingActions() async {
    final rows = await _db.query('outbox',
        where: "status = 'pending' AND entity = '_action'", orderBy: 'seq ASC');
    return rows.map(OutboxEntry.fromRow).toList();
  }

  Future<List<OutboxEntry>> rejectedEntries() async {
    // `deleted`: refused for good (row deleted by its owner), shown but never retried.
    final rows = await _db.query('outbox', where: "status IN ('rejected', 'deleted')", orderBy: 'seq ASC');
    return rows.map(OutboxEntry.fromRow).toList();
  }

  /// Entries held because their farm (or the account) is read-only (MS-03, MS-06), oldest first.
  Future<List<OutboxEntry>> heldEntries() async {
    final rows = await _db.query('outbox', where: "status = 'held'", orderBy: 'seq ASC');
    return rows.map(OutboxEntry.fromRow).toList();
  }

  /// Number of held entries (status `held`).
  Future<int> heldCount() async {
    final r = await _db.rawQuery("SELECT COUNT(*) AS c FROM outbox WHERE status = 'held'");
    return (r.first['c'] as int?) ?? 0;
  }

  /// Holds the entry [seq]: status `held`, [reason] kept in `last_error`, attempts unchanged. Only a pending entry is
  /// held (an entry replaced by a newer local edit meanwhile is left alone).
  Future<void> markHeld(int seq, String? reason) async {
    await _db.update('outbox', {'status': 'held', 'last_error': reason},
        where: "seq = ? AND status = 'pending'", whereArgs: [seq]);
    _notify('outbox');
  }

  /// Puts held entries back to `pending` (all, or only [seqs]); returns how many.
  Future<int> releaseHeld({Iterable<int>? seqs}) async {
    final ids = seqs?.toList();
    if (ids != null && ids.isEmpty) return 0;
    final n = ids == null
        ? await _db.update('outbox', {'status': 'pending', 'last_error': null}, where: "status = 'held'")
        : await _db.update('outbox', {'status': 'pending', 'last_error': null},
            where: "status = 'held' AND seq IN (${List.filled(ids.length, '?').join(',')})", whereArgs: ids);
    if (n > 0) _notify('outbox');
    return n;
  }

  Future<int> pendingCount() async {
    final r = await _db.rawQuery("SELECT COUNT(*) AS c FROM outbox WHERE status = 'pending'");
    return (r.first['c'] as int?) ?? 0;
  }

  // ------------------------------------------------------------------ params

  Future<void> savePack({
    required String code,
    required String version,
    required String? level,
    required String content,
    required String source,
    String? hash,
    String? signature,
  }) async {
    await _db.insert(
      'param_packs',
      {
        'code': code,
        'version': version,
        'level': level,
        'content': content,
        'hash': hash,
        'signature': signature,
        'source': source,
        'fetched_at': Dates.nowIso(),
      },
      conflictAlgorithm: ConflictAlgorithm.replace,
    );
    _notify('param_packs');
  }

  Future<List<Map<String, Object?>>> packs() => _db.query('param_packs');

  Future<bool> hasPack(String code, String version) async {
    final r = await _db.query('param_packs',
        where: 'code = ? AND version = ?', whereArgs: [code, version], limit: 1);
    return r.isNotEmpty;
  }

  /// Purges the farms the server no longer shares with this user (`revoked_farm_ids` of the pull, EF-CON-02):
  /// the farm row, every row of the synced tables carrying its `farm_id` (or a subject of it), their outbox
  /// entries (pending or rejected: never sent), the queued REST calls about them (reminders, alerts, farm
  /// paths, acts of their subjects), the kv keys of the farm (`...<farmId>`), the cached certificates of its
  /// acts (`cert.<eventId>`) and the reminder overrides of its subjects (`reminder_overrides`). One
  /// transaction. A farm OWNED by [ownerUserId] is never purged, nor a local farm whose owner is unknown
  /// (created on this phone, not yet acknowledged). Returns the farms of which something was actually
  /// deleted: the same list at the next pull deletes nothing, returns nothing and notifies nothing.
  Future<Set<String>> purgeFarms(Iterable<String> farmIds, {required String? ownerUserId}) async {
    final requested = farmIds.where((id) => id.isNotEmpty).toSet();
    if (requested.isEmpty) return const {};
    final purged = <String>{};
    await _db.transaction((txn) async {
      String marks(int n) => List.filled(n, '?').join(',');
      final overridesRow = await txn.query('kv', where: 'key = ?', whereArgs: [kReminderOverridesKey], limit: 1);
      final overrides = overridesRow.isEmpty || overridesRow.first['value'] == null
          ? <String, dynamic>{}
          : Map<String, dynamic>.from(jsonDecode(overridesRow.first['value'] as String) as Map);
      var overridesChanged = false;
      for (final id in requested) {
        final farmRow = await txn.query('farms', columns: ['data'], where: 'id = ?', whereArgs: [id], limit: 1);
        if (farmRow.isNotEmpty) {
          final owner = (jsonDecode(farmRow.first['data'] as String) as Map)['owner_id']?.toString();
          if (owner == null || owner.isEmpty || owner == ownerUserId) {
            debugPrint('LocalDb.purgeFarms: farm $id kept (owned by this user or owner unknown)');
            continue;
          }
        }
        var deleted = 0;
        // Subjects of the farm: rows of other tables may point at them without their own farm_id.
        final subjects = <String>{
          for (final t in const ['batches', 'dogs'])
            for (final r in await txn.query(t, columns: ['id'], where: 'farm_id = ?', whereArgs: [id])) r['id'] as String,
        };
        final removed = <String, Set<String>>{};
        for (final t in kSyncedEntities) {
          final where = StringBuffer('farm_id = ?');
          final args = <Object?>[id];
          if (subjects.isNotEmpty) {
            where.write(' OR subject_id IN (${marks(subjects.length)})');
            args.addAll(subjects);
          }
          final found = await txn.query(t, columns: ['id'], where: where.toString(), whereArgs: args);
          removed[t] = {for (final r in found) r['id'] as String};
          deleted += await txn.delete(t, where: where.toString(), whereArgs: args);
        }
        final gone = <String>{for (final s in removed.values) ...s};
        for (final o in await txn.query('outbox')) {
          final entity = o['entity'] as String;
          final entityId = o['entity_id'] as String;
          final payload = o['payload'] == null ? const <String, dynamic>{} : jsonDecode(o['payload'] as String);
          final p = payload is Map ? payload : const {};
          bool drop;
          if (entity == '_action') {
            drop = _actionTouches(p, {id}, gone, subjects);
          } else {
            final local = p['_local'];
            final farm = entity == 'farms' ? entityId : (p['farm_id'] ?? (local is Map ? local['farm_id'] : null))?.toString();
            drop = (removed[entity]?.contains(entityId) ?? false) || farm == id || subjects.contains(p['subject_id']?.toString());
          }
          if (drop) deleted += await txn.delete('outbox', where: 'seq = ?', whereArgs: [o['seq']]);
        }
        deleted += await txn.delete('kv', where: 'key LIKE ?', whereArgs: ['%$id']);
        for (final e in removed['health_events'] ?? const <String>{}) {
          deleted += await txn.delete('kv', where: 'key = ?', whereArgs: ['cert.$e']);
        }
        final before = overrides.length;
        overrides.removeWhere((key, _) => subjects.contains(key.split(':').first));
        if (overrides.length != before) {
          overridesChanged = true;
          deleted += before - overrides.length;
        }
        if (deleted > 0) purged.add(id);
      }
      if (overridesChanged) {
        await txn.insert('kv', {'key': kReminderOverridesKey, 'value': jsonEncode(overrides)},
            conflictAlgorithm: ConflictAlgorithm.replace);
      }
    });
    if (purged.isNotEmpty) {
      for (final t in [...kSyncedEntities, 'outbox', 'kv']) {
        _notify(t);
      }
    }
    return purged;
  }

  /// A queued REST call about a purged farm: its path names the farm or a purged row (reminder, alert...), or
  /// its body carries the farm or one of its subjects.
  static bool _actionTouches(Map<dynamic, dynamic> action, Set<String> farms, Set<String> rows, Set<String> subjects) {
    final path = action['path']?.toString() ?? '';
    for (final segment in path.split('/')) {
      if (farms.contains(segment) || rows.contains(segment) || subjects.contains(segment)) return true;
    }
    bool walk(Object? v) {
      if (v is Map) {
        for (final e in v.entries) {
          final k = e.key.toString();
          final s = e.value?.toString();
          if ((k == 'farm_id' && farms.contains(s)) || (k == 'subject_id' && subjects.contains(s))) return true;
          if (walk(e.value)) return true;
        }
      } else if (v is List) {
        for (final x in v) {
          if (walk(x)) return true;
        }
      }
      return false;
    }

    return walk(action['body']);
  }

  /// A pushed change refused because the owner deleted the row (409 `DELETED`, D3): the local copy is
  /// removed and the outbox entry is kept with status `deleted` and [label] (shown in Settings, never
  /// resent: `retryRejected` leaves it alone).
  Future<void> markDeletedOnServer(int seq, String table, String id, String label) async {
    await _db.transaction((txn) async {
      await txn.delete(table, where: 'id = ?', whereArgs: [id]);
      await txn.update('outbox', {'status': 'deleted', 'last_error': label}, where: 'seq = ?', whereArgs: [seq]);
    });
    _notify(table);
    _notify('outbox');
  }

  /// kv key of the usage-measurement choice (EF-ANA-01). It is the choice of ONE person: erased by [wipeUserData] like
  /// the rest of the kv (back to the default « off », Q-MOBFIN-05), so that on a shared phone the next person never
  /// inherits it.
  static const String kvAnalyticsEnabled = 'analytics.enabled';

  /// Wipes user data (logout / account deletion). Keeps bundled packs.

  /// Sign-out wipe. Entries held while read-only (MS-03, MS-06) are entries the farmer typed and that were never
  /// accepted by the server: the wipe REFUSES ([HeldEntriesNotDiscarded], nothing erased) unless [discardHeld] says the
  /// farmer confirmed their loss (revue B1). [discardAtMost]: the number of held entries the farmer saw when confirming;
  /// more held since then (a sync ran meanwhile) refuses again, so that the dialog asks once more.
  Future<void> wipeUserData({bool discardHeld = false, int? discardAtMost}) async {
    await _db.transaction((txn) async {
      final r = await txn.rawQuery("SELECT COUNT(*) AS c FROM outbox WHERE status = 'held'");
      final held = (r.first['c'] as int?) ?? 0;
      final allowed = discardHeld ? (discardAtMost ?? held) : 0;
      if (held > allowed) throw HeldEntriesNotDiscarded(held);
      for (final t in kSyncedEntities) {
        await txn.delete(t);
      }
      await txn.delete('outbox');
      await txn.delete('kv');
      await txn.delete('param_packs', where: "source != 'bundled'");
    });
    // PDF temporaires de certificats : en clair, hors SQLCipher.
    await CertTempFiles.purge();
    for (final t in [...kSyncedEntities, 'outbox', 'kv', 'param_packs']) {
      _notify(t);
    }
  }
}

/// [LocalDb.wipeUserData] refused: [count] entries held while read-only would be lost; nothing was erased. The screen
/// warns the farmer (unsent entries) and calls `AppSession.signOutDiscardingHeld` only after confirmation.
class HeldEntriesNotDiscarded implements Exception {
  const HeldEntriesNotDiscarded(this.count);
  final int count;

  @override
  String toString() => 'HeldEntriesNotDiscarded($count)';
}
