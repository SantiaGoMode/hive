const express = require('express');
const router = express.Router();
const rooms = require('../lib/rooms');
const roomRuns = require('../lib/roomRuns');
const { validateBody, createRoomSchema, updateRoomSchema } = require('../lib/validate');

router.get('/', (req, res) => {
  res.json(rooms.listRooms());
});

router.get('/:id', (req, res) => {
  const room = rooms.getRoom(req.params.id);
  if (!room) return res.status(404).json({ error: 'Room not found' });
  res.json({ ...room, active: roomRuns.hasActiveRun(req.params.id) });
});

router.post('/', validateBody(createRoomSchema), (req, res) => {
  try {
    const room = rooms.createRoom(req.body);
    res.status(201).json(room);
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

router.put('/:id', validateBody(updateRoomSchema), (req, res) => {
  try {
    const updated = rooms.updateRoom(req.params.id, req.body);
    if (!updated) return res.status(404).json({ error: 'Room not found' });
    res.json(updated);
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

router.delete('/:id', (req, res) => {
  const deleted = rooms.deleteRoom(req.params.id);
  if (!deleted) return res.status(404).json({ error: 'Room not found' });
  res.json({ success: true });
});

router.delete('/:id/messages', (req, res) => {
  const cleared = rooms.clearRoomMessages(req.params.id);
  if (!cleared) return res.status(404).json({ error: 'Room not found' });
  res.json({ success: true });
});

module.exports = router;
