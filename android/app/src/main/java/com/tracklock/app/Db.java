package com.tracklock.app;

import android.content.ContentValues;
import android.content.Context;
import android.database.Cursor;
import android.database.sqlite.SQLiteDatabase;
import android.database.sqlite.SQLiteOpenHelper;
import android.location.Location;
import org.json.JSONArray;
import org.json.JSONObject;
import java.util.ArrayList;
import java.util.List;
import java.util.UUID;

/** Offline queue: locations and command results wait here until the internet is back. */
public final class Db extends SQLiteOpenHelper {
    private static Db inst;
    public static synchronized Db get(Context c) { if (inst == null) inst = new Db(c.getApplicationContext()); return inst; }
    private Db(Context c) { super(c, "tracklock.db", null, 2); }

    @Override public void onCreate(SQLiteDatabase db) {
        db.execSQL("create table points (id text primary key, at integer not null, lat real not null, lng real not null, acc real, speed real, battery integer, source text)");
        db.execSQL("create table acks (id text primary key, status text not null, result text)");
        onUpgrade(db, 1, 2);
    }
    @Override public void onUpgrade(SQLiteDatabase db, int o, int n) {
        if (o < 2) {
            db.execSQL("create table if not exists events (id text primary key, at integer not null, kind text not null, detail text, lat real, lng real)");
            db.execSQL("create table if not exists photos (id text primary key, at integer not null, reason text, path text not null, lat real, lng real)");
        }
    }

    // ---------- alerts (SIM change, wrong PIN, SMS commands …) ----------
    public synchronized void addEvent(String kind, JSONObject detail, Location l) {
        ContentValues v = new ContentValues();
        v.put("id", UUID.randomUUID().toString());
        v.put("at", System.currentTimeMillis());
        v.put("kind", kind);
        v.put("detail", detail == null ? "{}" : detail.toString());
        if (l != null) { v.put("lat", l.getLatitude()); v.put("lng", l.getLongitude()); }
        getWritableDatabase().insert("events", null, v);
        getWritableDatabase().execSQL("delete from events where id in (select id from events order by at desc limit -1 offset 500)");
    }

    public synchronized JSONArray events(List<String> ids) {
        JSONArray a = new JSONArray();
        try (Cursor c = getReadableDatabase().rawQuery("select id, at, kind, detail, lat, lng from events order by at limit 100", null)) {
            while (c.moveToNext()) {
                JSONObject o = new JSONObject();
                o.put("id", c.getString(0));
                o.put("at", Api.iso(c.getLong(1)));
                o.put("kind", c.getString(2));
                o.put("detail", new JSONObject(c.getString(3) == null ? "{}" : c.getString(3)));
                if (!c.isNull(4)) { o.put("lat", c.getDouble(4)); o.put("lng", c.getDouble(5)); }
                a.put(o);
                ids.add(c.getString(0));
            }
        } catch (Exception ignored) {}
        return a;
    }

    public synchronized void deleteEvents(List<String> ids) { for (String id : ids) getWritableDatabase().delete("events", "id=?", new String[]{id}); }

    // ---------- photos waiting to upload ----------
    public synchronized void addPhoto(String id, String path, String reason, Location l) {
        ContentValues v = new ContentValues();
        v.put("id", id); v.put("at", System.currentTimeMillis()); v.put("reason", reason); v.put("path", path);
        if (l != null) { v.put("lat", l.getLatitude()); v.put("lng", l.getLongitude()); }
        getWritableDatabase().insert("photos", null, v);
    }

    /** {id, at, reason, path, lat, lng} of the oldest photo waiting, or null. */
    public synchronized String[] nextPhoto() {
        try (Cursor c = getReadableDatabase().rawQuery("select id, at, reason, path, lat, lng from photos order by at limit 1", null)) {
            if (!c.moveToFirst()) return null;
            return new String[]{c.getString(0), String.valueOf(c.getLong(1)), c.getString(2), c.getString(3), c.isNull(4) ? null : String.valueOf(c.getDouble(4)), c.isNull(5) ? null : String.valueOf(c.getDouble(5))};
        }
    }

    public synchronized void deletePhoto(String id) { getWritableDatabase().delete("photos", "id=?", new String[]{id}); }

    public synchronized int photoCount() {
        try (Cursor c = getReadableDatabase().rawQuery("select count(*) from photos", null)) { return c.moveToFirst() ? c.getInt(0) : 0; }
    }

    public synchronized void addPoint(Location l, int battery, String source) {
        ContentValues v = new ContentValues();
        v.put("id", UUID.randomUUID().toString());
        v.put("at", l.getTime() > 0 ? l.getTime() : System.currentTimeMillis());
        v.put("lat", l.getLatitude());
        v.put("lng", l.getLongitude());
        if (l.hasAccuracy()) v.put("acc", l.getAccuracy());
        if (l.hasSpeed()) v.put("speed", l.getSpeed());
        if (battery >= 0) v.put("battery", battery);
        v.put("source", source);
        getWritableDatabase().insert("points", null, v);
        // Keep at most ~30 days of 5-minute points if the phone stays offline for a very long time.
        getWritableDatabase().execSQL("delete from points where id in (select id from points order by at desc limit -1 offset 9000)");
    }

    /** Oldest-first batch, as the JSON the server expects, plus the ids to delete after a successful upload. */
    public synchronized JSONArray batch(int max, List<String> ids) {
        JSONArray a = new JSONArray();
        try (Cursor c = getReadableDatabase().rawQuery("select id, at, lat, lng, acc, speed, battery, source from points order by at limit " + max, null)) {
            while (c.moveToNext()) {
                JSONObject o = new JSONObject();
                o.put("id", c.getString(0));
                o.put("at", Api.iso(c.getLong(1)));
                o.put("lat", c.getDouble(2));
                o.put("lng", c.getDouble(3));
                if (!c.isNull(4)) o.put("acc", c.getDouble(4));
                if (!c.isNull(5)) o.put("speed", c.getDouble(5));
                if (!c.isNull(6)) o.put("battery", c.getInt(6));
                o.put("source", c.getString(7));
                a.put(o);
                ids.add(c.getString(0));
            }
        } catch (Exception ignored) {}
        return a;
    }

    public synchronized void deletePoints(List<String> ids) {
        SQLiteDatabase db = getWritableDatabase();
        db.beginTransaction();
        try { for (String id : ids) db.delete("points", "id=?", new String[]{id}); db.setTransactionSuccessful(); } finally { db.endTransaction(); }
    }

    public synchronized int pointCount() {
        try (Cursor c = getReadableDatabase().rawQuery("select count(*) from points", null)) { return c.moveToFirst() ? c.getInt(0) : 0; }
    }

    public synchronized void addAck(String id, String status, JSONObject result) {
        ContentValues v = new ContentValues();
        v.put("id", id); v.put("status", status); v.put("result", result == null ? "{}" : result.toString());
        getWritableDatabase().insertWithOnConflict("acks", null, v, SQLiteDatabase.CONFLICT_REPLACE);
    }

    public synchronized List<String[]> acks() {
        List<String[]> out = new ArrayList<>();
        try (Cursor c = getReadableDatabase().rawQuery("select id, status, result from acks", null)) {
            while (c.moveToNext()) out.add(new String[]{c.getString(0), c.getString(1), c.getString(2)});
        }
        return out;
    }

    public synchronized void deleteAck(String id) { getWritableDatabase().delete("acks", "id=?", new String[]{id}); }
}
