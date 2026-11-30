package com.apkpro.sana_mlsqat_watsab;

import android.content.ContentProvider;
import android.content.ContentValues;
import android.content.Context;
import android.content.UriMatcher;
import android.content.res.AssetFileDescriptor;
import android.database.Cursor;
import android.database.MatrixCursor;
import android.net.Uri;
import android.os.ParcelFileDescriptor;
import android.text.TextUtils;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.File;
import java.io.FileInputStream;
import java.io.FileNotFoundException;
import java.nio.charset.StandardCharsets;
import java.util.List;

public class StickerContentProvider extends ContentProvider {
    public static final String STICKER_PACK_IDENTIFIER_IN_QUERY = "sticker_pack_identifier";
    public static final String STICKER_PACK_NAME_IN_QUERY = "sticker_pack_name";
    public static final String STICKER_PACK_PUBLISHER_IN_QUERY = "sticker_pack_publisher";
    public static final String STICKER_PACK_ICON_IN_QUERY = "sticker_pack_icon";
    public static final String ANDROID_APP_DOWNLOAD_LINK_IN_QUERY = "android_play_store_link";
    public static final String IOS_APP_DOWNLOAD_LINK_IN_QUERY = "ios_app_download_link";
    public static final String PUBLISHER_EMAIL = "sticker_pack_publisher_email";
    public static final String PUBLISHER_WEBSITE = "sticker_pack_publisher_website";
    public static final String PRIVACY_POLICY_WEBSITE = "sticker_pack_privacy_policy_website";
    public static final String LICENSE_AGREEMENT_WEBSITE = "sticker_pack_license_agreement_website";
    public static final String IMAGE_DATA_VERSION = "image_data_version";
    public static final String AVOID_CACHE = "whatsapp_will_not_cache_stickers";
    public static final String ANIMATED_STICKER_PACK = "animated_sticker_pack";
    public static final String STICKER_FILE_NAME_IN_QUERY = "sticker_file_name";
    public static final String STICKER_FILE_EMOJI_IN_QUERY = "sticker_emoji";

    private static final int METADATA_CODE = 1;
    private static final int METADATA_CODE_FOR_SINGLE_PACK = 2;
    private static final int STICKERS_CODE = 3;
    private static final int STICKERS_ASSET_CODE = 4;

    private UriMatcher uriMatcher;
    private String authority;

    @Override
    public boolean onCreate() {
        Context ctx = getContext();
        if (ctx == null) return false;
        authority = ctx.getPackageName() + ".stickercontentprovider";
        uriMatcher = new UriMatcher(UriMatcher.NO_MATCH);
        uriMatcher.addURI(authority, "metadata", METADATA_CODE);
        uriMatcher.addURI(authority, "metadata/*", METADATA_CODE_FOR_SINGLE_PACK);
        uriMatcher.addURI(authority, "stickers/*", STICKERS_CODE);
        uriMatcher.addURI(authority, "stickers_asset/*/*", STICKERS_ASSET_CODE);
        return true;
    }

    private JSONArray readPacksMetadata() {
        Context ctx = getContext();
        if (ctx == null) return new JSONArray();
        File metaFile = new File(new File(ctx.getFilesDir(), "stickers"), "packs.json");
        if (!metaFile.exists()) return new JSONArray();
        try (FileInputStream fis = new FileInputStream(metaFile)) {
            byte[] buf = new byte[(int) metaFile.length()];
            int read = 0;
            while (read < buf.length) {
                int r = fis.read(buf, read, buf.length - read);
                if (r < 0) break;
                read += r;
            }
            return new JSONArray(new String(buf, 0, read, StandardCharsets.UTF_8));
        } catch (Exception e) {
            return new JSONArray();
        }
    }

    private MatrixCursor buildMetadataCursor(JSONArray packs, String filterId) {
        MatrixCursor cursor = new MatrixCursor(new String[]{
                STICKER_PACK_IDENTIFIER_IN_QUERY,
                STICKER_PACK_NAME_IN_QUERY,
                STICKER_PACK_PUBLISHER_IN_QUERY,
                STICKER_PACK_ICON_IN_QUERY,
                ANDROID_APP_DOWNLOAD_LINK_IN_QUERY,
                IOS_APP_DOWNLOAD_LINK_IN_QUERY,
                PUBLISHER_EMAIL,
                PUBLISHER_WEBSITE,
                PRIVACY_POLICY_WEBSITE,
                LICENSE_AGREEMENT_WEBSITE,
                IMAGE_DATA_VERSION,
                AVOID_CACHE,
                ANIMATED_STICKER_PACK
        });
        for (int i = 0; i < packs.length(); i++) {
            JSONObject p = packs.optJSONObject(i);
            if (p == null) continue;
            String id = p.optString("identifier", "");
            if (filterId != null && !filterId.equals(id)) continue;
            cursor.addRow(new Object[]{
                    id,
                    p.optString("name", "Stickers"),
                    p.optString("publisher", "Sticker Studio"),
                    p.optString("trayImageFile", "tray.png"),
                    p.optString("androidPlayStoreLink", ""),
                    p.optString("iosAppStoreLink", ""),
                    p.optString("publisherEmail", ""),
                    p.optString("publisherWebsite", ""),
                    p.optString("privacyPolicyWebsite", ""),
                    p.optString("licenseAgreementWebsite", ""),
                    p.optString("imageDataVersion", "1"),
                    p.optBoolean("avoidCache", false) ? 1 : 0,
                    p.optBoolean("animatedStickerPack", false) ? 1 : 0
            });
        }
        return cursor;
    }

    private MatrixCursor buildStickersCursor(JSONArray packs, String identifier) {
        MatrixCursor cursor = new MatrixCursor(new String[]{
                STICKER_FILE_NAME_IN_QUERY,
                STICKER_FILE_EMOJI_IN_QUERY
        });
        for (int i = 0; i < packs.length(); i++) {
            JSONObject p = packs.optJSONObject(i);
            if (p == null || !identifier.equals(p.optString("identifier", ""))) continue;
            JSONArray stickers = p.optJSONArray("stickers");
            if (stickers == null) break;
            for (int j = 0; j < stickers.length(); j++) {
                JSONObject st = stickers.optJSONObject(j);
                if (st == null) continue;
                String fileName = st.optString("imageFile", "");
                JSONArray emojisArr = st.optJSONArray("emojis");
                StringBuilder emojis = new StringBuilder();
                if (emojisArr != null) {
                    for (int k = 0; k < emojisArr.length(); k++) {
                        if (k > 0) emojis.append(",");
                        emojis.append(emojisArr.optString(k, ""));
                    }
                }
                if (emojis.length() == 0) emojis.append("😀");
                cursor.addRow(new Object[]{fileName, emojis.toString()});
            }
            break;
        }
        return cursor;
    }

    @Override
    public Cursor query(Uri uri, String[] projection, String selection, String[] selectionArgs, String sortOrder) {
        int code = uriMatcher != null ? uriMatcher.match(uri) : UriMatcher.NO_MATCH;
        JSONArray packs = readPacksMetadata();
        if (code == METADATA_CODE) {
            return buildMetadataCursor(packs, null);
        } else if (code == METADATA_CODE_FOR_SINGLE_PACK) {
            return buildMetadataCursor(packs, uri.getLastPathSegment());
        } else if (code == STICKERS_CODE) {
            String id = uri.getLastPathSegment();
            return buildStickersCursor(packs, id != null ? id : "");
        }
        throw new IllegalArgumentException("Unknown sticker URI: " + uri);
    }

    @Override
    public AssetFileDescriptor openAssetFile(Uri uri, String mode) throws FileNotFoundException {
        if (uriMatcher == null || uriMatcher.match(uri) != STICKERS_ASSET_CODE) {
            throw new FileNotFoundException("Unsupported URI: " + uri);
        }
        Context ctx = getContext();
        if (ctx == null) throw new FileNotFoundException("Missing context");
        List<String> segments = uri.getPathSegments();
        if (segments == null || segments.size() < 3) {
            throw new FileNotFoundException("Invalid sticker asset path: " + uri);
        }
        String identifier = segments.get(segments.size() - 2);
        String fileName = segments.get(segments.size() - 1);
        if (TextUtils.isEmpty(identifier) || TextUtils.isEmpty(fileName)
                || identifier.contains("..") || fileName.contains("..")
                || identifier.contains("/") || fileName.contains("/")) {
            throw new FileNotFoundException("Invalid sticker file segment");
        }
        File target = new File(new File(new File(ctx.getFilesDir(), "stickers"), identifier), fileName);
        if (!target.exists() || !target.isFile()) {
            throw new FileNotFoundException("Sticker asset not found: " + target.getName());
        }
        ParcelFileDescriptor pfd = ParcelFileDescriptor.open(target, ParcelFileDescriptor.MODE_READ_ONLY);
        return new AssetFileDescriptor(pfd, 0, AssetFileDescriptor.UNKNOWN_LENGTH);
    }

    @Override
    public String getType(Uri uri) {
        int code = uriMatcher != null ? uriMatcher.match(uri) : UriMatcher.NO_MATCH;
        switch (code) {
            case METADATA_CODE:
                return "vnd.android.cursor.dir/vnd." + authority + ".metadata";
            case METADATA_CODE_FOR_SINGLE_PACK:
                return "vnd.android.cursor.item/vnd." + authority + ".metadata";
            case STICKERS_CODE:
                return "vnd.android.cursor.dir/vnd." + authority + ".stickers";
            case STICKERS_ASSET_CODE:
                String last = uri.getLastPathSegment();
                return (last != null && last.toLowerCase().endsWith(".png")) ? "image/png" : "image/webp";
            default:
                throw new IllegalArgumentException("Unknown sticker URI: " + uri);
        }
    }

    @Override
    public Uri insert(Uri uri, ContentValues values) {
        throw new UnsupportedOperationException("Not supported");
    }

    @Override
    public int delete(Uri uri, String selection, String[] selectionArgs) {
        throw new UnsupportedOperationException("Not supported");
    }

    @Override
    public int update(Uri uri, ContentValues values, String selection, String[] selectionArgs) {
        throw new UnsupportedOperationException("Not supported");
    }
}
