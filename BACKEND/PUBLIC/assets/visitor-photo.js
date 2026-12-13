/*
 * Visitor photos: turn a picked or camera file into a small JPEG data URL.
 *
 * The site's Content-Security-Policy allows images from 'self', data:, http: and https:
 * but not blob:, so loading the file through URL.createObjectURL() fails on every
 * phone. This reads the file with createImageBitmap() (no URL at all) or, where that
 * is missing, as a data: URL.
 *
 *   shrinkPhoto(file, { max: 640, limit: 330000 }) -> Promise<string data URL>
 *   Rejects with an Error whose message can be shown to the visitor.
 */
(function () {
    'use strict';

    async function viaBitmap(file) {
        if (typeof window.createImageBitmap !== 'function') throw new Error('no bitmap');
        try { return await createImageBitmap(file, { imageOrientation: 'from-image' }); }
        catch (_) { return await createImageBitmap(file); }
    }

    function viaReader(file) {
        return new Promise(function (resolve, reject) {
            var fr = new FileReader();
            fr.onload = function () {
                var img = new Image();
                img.onload = function () { resolve(img); };
                img.onerror = function () { reject(new Error('decode')); };
                img.src = fr.result;
            };
            fr.onerror = function () { reject(fr.error || new Error('read')); };
            fr.readAsDataURL(file);
        });
    }

    function encode(src, w, h, max, limit) {
        var size = max, data = '';
        for (var round = 0; round < 4; round++) {
            var k = Math.min(1, size / Math.max(w, h));
            var c = document.createElement('canvas');
            c.width = Math.max(1, Math.round(w * k));
            c.height = Math.max(1, Math.round(h * k));
            var ctx = c.getContext('2d');
            ctx.fillStyle = '#fff'; // transparent PNGs turn black in JPEG otherwise
            ctx.fillRect(0, 0, c.width, c.height);
            ctx.drawImage(src, 0, 0, c.width, c.height);
            var q = 0.8;
            data = c.toDataURL('image/jpeg', q);
            while (data.length > limit && q > 0.35) { q -= 0.1; data = c.toDataURL('image/jpeg', q); }
            if (data.length <= limit) return data;
            size = Math.round(size * 0.75);
        }
        return data;
    }

    window.shrinkPhoto = async function (file, opts) {
        opts = opts || {};
        var max = opts.max || 640, limit = opts.limit || 330000;
        if (!file) throw new Error('No photo was taken.');
        if (file.type && !/^image\//i.test(file.type)) throw new Error('That file is not a photo. Please choose a photo.');
        var src;
        try { src = await viaBitmap(file); }
        catch (_) {
            try { src = await viaReader(file); }
            catch (e) {
                throw new Error(/hei[cf]/i.test(file.type || file.name || '')
                    ? 'This phone saved the photo as HEIC, which the browser cannot open. Please use Take photo, or choose a JPG photo.'
                    : 'Could not read that photo. Please take it again.');
            }
        }
        var w = src.width || src.naturalWidth, h = src.height || src.naturalHeight;
        if (!w || !h) throw new Error('Could not read that photo. Please take it again.');
        var data = encode(src, w, h, max, limit);
        if (src.close) try { src.close(); } catch (_) { /* ignore */ }
        if (!/^data:image\/jpeg;base64,/.test(data) || data.length > limit) throw new Error('Could not make the photo small enough. Please take it again.');
        return data;
    };
})();
