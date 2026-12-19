// Add a stored conversation to an open room, as a seat that keeps its own session.
import 'dart:async';

import 'package:dsh_client/dsh_client.dart';
import 'package:flutter/material.dart';

import '../../state/hive_state.dart';
import '../common/app_sheet.dart';
import '../common/sheet_title_bar.dart';

String _say(BuildContext context, String zh, String en) =>
    Localizations.localeOf(context).languageCode == 'zh' ? zh : en;

/// Lists the stored sessions each reachable Host can seat; adding one closes the sheet.
Future<void> showRoomSessionsSheet(BuildContext context, {required HiveRoom room, required List<HiveSource> devices}) =>
    showAppSheet<void>(context, isScrollControlled: true, builder: (_) => _RoomSessionsSheet(room: room, devices: devices));

class _RoomSessionsSheet extends StatefulWidget {
  const _RoomSessionsSheet({required this.room, required this.devices});

  final HiveRoom room;
  final List<HiveSource> devices;

  @override
  State<_RoomSessionsSheet> createState() => _RoomSessionsSheetState();
}

class _RoomSessionsSheetState extends State<_RoomSessionsSheet> {
  final _options = <String, List<HiveSessionOption>>{};
  var _loading = true, _busy = false, _mirror = true;
  var _history = 'digest';
  String? _error;

  @override
  void initState() {
    super.initState();
    unawaited(_load());
  }

  Future<void> _load() async {
    final found = <String, List<HiveSessionOption>>{};
    for (final device in widget.devices) {
      final watch = device.watch;
      if (watch == null || !device.view.roomCaps.existingSessions) continue;
      try {
        found[device.view.id] = await watch.sessionOptions();
      } catch (_) {
        // A Host that cannot list its sessions simply offers none.
      }
    }
    if (!mounted) return;
    setState(() {
      _options.addAll(found);
      _loading = false;
    });
  }

  Future<void> _add(HiveSource device, HiveSessionOption session) async {
    final room = widget.room, roomWatch = room.source.watch, deviceWatch = device.watch;
    if (_busy || roomWatch == null || deviceWatch == null) return;
    setState(() {
      _busy = true;
      _error = null;
    });
    final history = {'mode': _history};
    try {
      if (device.view.id == room.source.view.id) {
        await roomWatch.addSeat(room.id, session: session.key, history: history, mirror: _mirror);
      } else {
        final made = await roomWatch.addSeat(room.id, agent: '${session.agent}@${device.view.id}');
        final seat = made['seat'];
        if (seat is! String) throw StateError('seat was not made');
        await deviceWatch.bindSeat(room.id, seat, session.key,
            lead: room.source.view.id, history: history, mirror: _mirror);
      }
      if (mounted) Navigator.of(context).pop();
    } catch (error) {
      if (mounted) {
        setState(() {
          _busy = false;
          _error = '$error';
        });
      }
    }
  }

  @override
  Widget build(BuildContext context) {
    final theme = Theme.of(context);
    final devices = [
      for (final device in widget.devices)
        if (device.watch != null && device.view.roomCaps.existingSessions) device,
    ];
    Widget head(String text) => Padding(
      padding: const EdgeInsets.fromLTRB(20, 14, 20, 4),
      child: Text(text, style: theme.textTheme.labelLarge?.copyWith(color: theme.colorScheme.onSurfaceVariant)),
    );
    Widget choice(String value, String label) => ChoiceChip(
      label: Text(label),
      selected: _history == value,
      onSelected: _busy ? null : (_) => setState(() => _history = value),
    );
    return SafeArea(
      top: false,
      child: Padding(
        padding: EdgeInsets.only(bottom: 14 + MediaQuery.viewInsetsOf(context).bottom),
        child: SingleChildScrollView(
          child: Column(
            mainAxisSize: MainAxisSize.min,
            crossAxisAlignment: CrossAxisAlignment.stretch,
            children: [
              SheetTitleBar(_say(context, '添加已有会话', 'Add an existing conversation')),
              head(_say(context, '把旧会话带进群里的内容', 'What to carry from the older conversation')),
              Padding(
                padding: const EdgeInsets.symmetric(horizontal: 16),
                child: Wrap(spacing: 8, runSpacing: 8, children: [
                  choice('off', _say(context, '不载入', 'Nothing')),
                  choice('digest', _say(context, '压缩摘要', 'Compressed')),
                  choice('full', _say(context, '完整历史', 'Full')),
                ]),
              ),
              SwitchListTile(
                value: _mirror,
                onChanged: _busy ? null : (value) => setState(() => _mirror = value),
                title: Text(_say(context, '把原窗口的后续对话同步到群里', 'Bring later replies from its own window here')),
              ),
              if (_error != null)
                Padding(
                  padding: const EdgeInsets.fromLTRB(20, 4, 20, 4),
                  child: Text(_error!, style: theme.textTheme.bodySmall?.copyWith(color: theme.colorScheme.error)),
                ),
              if (_loading)
                const Padding(
                  padding: EdgeInsets.all(24),
                  child: Center(child: CircularProgressIndicator()),
                )
              else if (devices.isEmpty)
                Padding(
                  padding: const EdgeInsets.all(20),
                  child: Text(_say(context, '这台主机还不能选已有会话', 'This Host cannot offer stored conversations yet')),
                )
              else for (final device in devices) ...[
                head(device.name),
                if ((_options[device.view.id] ?? const []).isEmpty)
                  Padding(
                    padding: const EdgeInsets.fromLTRB(20, 4, 20, 8),
                    child: Text(_say(context, '没有可选的会话', 'Nothing to choose'), style: theme.textTheme.bodySmall),
                  )
                else
                  for (final session in _options[device.view.id]!)
                    ListTile(
                      dense: true,
                      title: Text(session.title.isEmpty ? session.key : session.title, maxLines: 1, overflow: TextOverflow.ellipsis),
                      subtitle: Text([
                        if (session.cwd.isNotEmpty) session.cwd,
                        if (session.archived) _say(context, '已归档', 'Archived'),
                        if (session.seatedIn.isNotEmpty)
                          _say(context, '已在群「${session.seatedIn.first.title}」', 'In room “${session.seatedIn.first.title}”'),
                      ].join(' · '), maxLines: 2, overflow: TextOverflow.ellipsis),
                      enabled: !_busy && !session.archived && session.seatedIn.isEmpty,
                      trailing: _busy ? null : const Icon(Icons.add),
                      onTap: () => _add(device, session),
                    ),
              ],
            ],
          ),
        ),
      ),
    );
  }
}

/// Picks one stored conversation for a room that is about to be opened; null when left.
Future<({HiveSource device, HiveSessionOption session})?> pickRoomSession(BuildContext context, {required List<HiveSource> devices}) =>
    showAppSheet<({HiveSource device, HiveSessionOption session})>(context,
        isScrollControlled: true, builder: (_) => _PickRoomSession(devices: devices));

class _PickRoomSession extends StatefulWidget {
  const _PickRoomSession({required this.devices});

  final List<HiveSource> devices;

  @override
  State<_PickRoomSession> createState() => _PickRoomSessionState();
}

class _PickRoomSessionState extends State<_PickRoomSession> {
  final _options = <String, List<HiveSessionOption>>{};
  var _loading = true;

  @override
  void initState() {
    super.initState();
    unawaited(_load());
  }

  Future<void> _load() async {
    final found = <String, List<HiveSessionOption>>{};
    for (final device in widget.devices) {
      final watch = device.watch;
      if (watch == null || !device.view.roomCaps.existingSessions) continue;
      try {
        found[device.view.id] = await watch.sessionOptions();
      } catch (_) {}
    }
    if (!mounted) return;
    setState(() {
      _options.addAll(found);
      _loading = false;
    });
  }

  @override
  Widget build(BuildContext context) {
    final theme = Theme.of(context);
    final devices = [
      for (final device in widget.devices)
        if (device.watch != null && device.view.roomCaps.existingSessions) device,
    ];
    return SafeArea(
      top: false,
      child: ConstrainedBox(
        constraints: BoxConstraints(maxHeight: MediaQuery.sizeOf(context).height * 0.7),
        child: SingleChildScrollView(
          child: Column(
            mainAxisSize: MainAxisSize.min,
            crossAxisAlignment: CrossAxisAlignment.stretch,
            children: [
              SheetTitleBar(_say(context, '选择已有会话', 'Choose an existing conversation')),
              if (_loading)
                const Padding(padding: EdgeInsets.all(24), child: Center(child: CircularProgressIndicator()))
              else if (devices.isEmpty)
                Padding(padding: const EdgeInsets.all(20), child: Text(_say(context, '没有可选的会话', 'Nothing to choose')))
              else for (final device in devices) ...[
                if (devices.length > 1)
                  Padding(
                    padding: const EdgeInsets.fromLTRB(20, 14, 20, 4),
                    child: Text(device.name, style: theme.textTheme.labelLarge?.copyWith(color: theme.colorScheme.onSurfaceVariant)),
                  ),
                for (final session in _options[device.view.id] ?? const <HiveSessionOption>[])
                  ListTile(
                    dense: true,
                    title: Text(session.title.isEmpty ? session.key : session.title, maxLines: 1, overflow: TextOverflow.ellipsis),
                    subtitle: Text([
                      if (session.cwd.isNotEmpty) session.cwd,
                      if (session.archived) _say(context, '已归档', 'Archived'),
                      if (session.seatedIn.isNotEmpty)
                        _say(context, '已在群「${session.seatedIn.first.title}」', 'In room “${session.seatedIn.first.title}”'),
                    ].join(' · '), maxLines: 2, overflow: TextOverflow.ellipsis),
                    enabled: !session.archived && session.seatedIn.isEmpty,
                    onTap: () => Navigator.of(context).pop((device: device, session: session)),
                  ),
              ],
            ],
          ),
        ),
      ),
    );
  }
}
