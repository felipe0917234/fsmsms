(function () {
    'use strict';
    if (window.__cogniClearTracking) return;
    var config = window.COGNICLEAR_CONFIG;
    if (!config) return;
    var state = window.__cogniClearTracking = { status: 'initializing', clickId: '' };
    var trackingOrigin = config.trackingOrigin;
    var params = new URLSearchParams(window.location.search);
    // Accept only the two verified CogniClear routes; old product URLs cannot select another offer.
    var requestedCampaign = params.get('rtkcmpid') || params.get('cmpid') || '';
    var allowedCampaign = requestedCampaign === config.campaignId || requestedCampaign === config.newsbreakCampaignId;
    var campaignId = allowedCampaign ? requestedCampaign : config.campaignId;
    var isMeta = campaignId === config.campaignId;
    state.campaignId = campaignId;
    var localPreview = /^(localhost|127\.0\.0\.1|\[::1\])$/.test(window.location.hostname) || window.location.protocol === 'file:';
    var clickId = '';
    var cachebuster = String(Math.round(Date.now() / 1000));
    function getCookie(name) {
        try {
            var parts = ('; ' + document.cookie).split('; ' + name + '=');
            return parts.length === 2 ? parts.pop().split(';').shift() : '';
        } catch (error) {
            return '';
        }
    }
    function validId(value) {
        return typeof value === 'string' && /^[a-zA-Z0-9_-]{8,128}$/.test(value);
    }
    function decorateLink(link) {
        if (!link || !link.hasAttribute('data-checkout')) return;
        // A blocked/unfinished request must never send a visitor to an old offer.
        var url = new URL(clickId ? config.clickUrl : config.checkoutUrl);
        // Keep the session parameter appended by the existing WealthPay pixel.
        try {
            var existingParams = new URL(link.href).searchParams;
            existingParams.forEach(function (value, key) {
                if (/^(utm_[a-z0-9_]+|subid[0-9]+|sub12|sub13|ad_id|adset_id|placement|fbclid|gclid|ttclid)$/.test(key)) url.searchParams.set(key, value);
            });
        } catch (error) {}
        params.forEach(function (value, key) {
            if (/^(utm_[a-z0-9_]+|sub12|sub13|ad_id|adset_id|placement|fbclid|gclid|ttclid)$/.test(key) && !/[{}]/.test(value) && !url.searchParams.has(key)) url.searchParams.set(key, value);
        });
        if (clickId) {
            url.searchParams.set('clickid', clickId);
            url.searchParams.set('rtkck', cachebuster);
        } else {
            // Preserve marketing context without changing hid, affid or offer selection.
            params.forEach(function (value, key) {
                if (/^(utm_(source|medium|campaign|term|content|id)|sub(?:[1-9]|1[0-9]|20)|fbclid|gclid|ttclid)$/.test(key) && !/[{}]/.test(value)) {
                    url.searchParams.set(key, value);
                }
            });
        }
        link.href = url.href;
    }
    function decorateLinks() {
        document.querySelectorAll('a[data-checkout]').forEach(decorateLink);
    }
    // Handles tracking responses received before or after the cards enter the DOM.
    document.addEventListener('DOMContentLoaded', decorateLinks, { once: true });
    decorateLinks();
    function decorateClickedLink(event) {
        var target = event.target;
        if (target && typeof target.closest === 'function') {
            decorateLink(target.closest('a[href]'));
        }
    }
    document.addEventListener('click', decorateClickedLink, true);
    document.addEventListener('auxclick', decorateClickedLink, true);
    function sendGet(url) {
        if (localPreview) return;
        try {
            var xhr = new XMLHttpRequest();
            xhr.open('GET', url);
            xhr.timeout = 10000;
            xhr.send();
        } catch (error) {
            // A blocked reporting request must not interfere with navigation.
        }
    }
    function captureMetaParams() {
        var attempt = 0;
        var lastSent = '';
        var timer = window.setInterval(function () {
            attempt += 1;
            var fbp = getCookie('_fbp');
            var fbc = getCookie('_fbc');
            var signature = fbp + '|' + fbc;
            if ((fbp || fbc) && signature !== lastSent) {
                var url = new URL(trackingOrigin + '/clickupd/' + encodeURIComponent(clickId));
                if (fbp) url.searchParams.set('fbp', fbp);
                if (fbc) url.searchParams.set('fbc', fbc);
                sendGet(url.href);
                lastSent = signature;
            }
            if (attempt >= 10) window.clearInterval(timer);
        }, 1000);
    }
    function acceptClick(id) {
        if (clickId || !validId(id)) return;
        clickId = id;
        // Let the back redirect carry this visit even when cookies are blocked.
        window.__cogniClearClickId = id;
        state.clickId = id;
        state.status = 'ready';
        try {
            document.cookie = 'rtkclickid-store=' + encodeURIComponent(id) +
                '; max-age=2592000; path=/; SameSite=Lax' +
                (window.location.protocol === 'https:' ? '; Secure' : '');
        } catch (error) {
            // Links still receive the click ID when cookies are unavailable.
        }
        decorateLinks();
        if (localPreview) return;
        sendGet(trackingOrigin + '/view?clickid=' + encodeURIComponent(id));
        if (isMeta) captureMetaParams();
    }
    var incomingClickId = [params.get('rtkcid'), params.get('clickid')].find(validId);
    if (requestedCampaign && !allowedCampaign) incomingClickId = '';
    if (validId(incomingClickId)) {
        acceptClick(incomingClickId);
    } else if (localPreview) {
        state.status = 'local-preview';
    } else {
        state.status = 'pending';
        var requestUrl = new URL(trackingOrigin + '/' + encodeURIComponent(campaignId));
        params.forEach(function (value, key) {
            if (/^(utm_(source|medium|campaign|term|content|id)|sub(?:[1-9]|1[0-9]|20)|fbclid|gclid|ttclid|ref_id|cost)$/.test(key) && !/[{}]/.test(value)) {
                requestUrl.searchParams.set(key, value);
            }
        });
        requestUrl.searchParams.set('format', 'json');
        var fbp = getCookie('_fbp');
        var fbc = getCookie('_fbc');
        if (isMeta && fbp) requestUrl.searchParams.set('sub19', fbp);
        if (isMeta && fbc) requestUrl.searchParams.set('sub20', fbc);
        try {
            var xhr = new XMLHttpRequest();
            xhr.open('GET', requestUrl.href);
            xhr.timeout = 10000;
            xhr.onload = function () {
                try {
                    if (xhr.status < 200 || xhr.status >= 300) throw new Error('HTTP ' + xhr.status);
                    var response = JSON.parse(xhr.responseText);
                    if (!response || !validId(response.clickid)) throw new Error('Missing click ID');
                    acceptClick(response.clickid);
                } catch (error) {
                    state.status = 'checkout-fallback';
                    console.warn('RedTrack: could not associate this visit.', error.message);
                }
            };
            xhr.onerror = xhr.ontimeout = function () {
                state.status = 'checkout-fallback';
                console.warn('RedTrack: tracking request unavailable. Checkout links remain enabled.');
            };
            xhr.send();
        } catch (error) {
            state.status = 'checkout-fallback';
            console.warn('RedTrack: tracking request unavailable. Checkout links remain enabled.');
        }
    }
    // Preserve the Meta parameter helper already used by this integration.
    try {
        if (isMeta && !localPreview && !window.__rtkMetaCapiLoading) {
            window.__rtkMetaCapiLoading = true;
            var collect = function () {
                try {
                    var lib = window.clientParamBuilder;
                    if (lib && typeof lib.processAndCollectAllParams === 'function') {
                        lib.processAndCollectAllParams(window.location.href);
                    }
                } catch (error) {}
            };
            if (window.clientParamBuilder) {
                collect();
            } else {
                var script = document.createElement('script');
                script.src = 'https://unpkg.com/meta-capi-param-builder-clientjs/dist/clientParamBuilder.bundle.js';
                script.async = true;
                script.onload = collect;
                (document.head || document.documentElement).appendChild(script);
            }
        }
    } catch (error) {}
})();
