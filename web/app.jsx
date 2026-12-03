// ========================================
        // AutoPost Pro - Modern React Application
        // ========================================

        const { useState, useEffect, useCallback, useMemo, useRef, createContext, useContext } = React;

        const DEFAULT_FIREBASE_CONFIG = {
            apiKey: "AIzaSyCvxzc0u0lxvY5JxEIWKOp59pAGb78ocdA",
            authDomain: "autopost-8f16e.firebaseapp.com",
            databaseURL: "https://autopost-8f16e-default-rtdb.firebaseio.com",
            projectId: "autopost-8f16e",
            storageBucket: "autopost-8f16e.firebasestorage.app",
            messagingSenderId: "213973905650",
            appId: "1:213973905650:web:4875b21b380eda1a2de06b"
        };

        // Dynamic Firebase handles (loaded from /api/firebase-config with repo config fallback)
        let auth = null;
        let rtdb = null;

        async function initFirebaseFromServer() {
            if (auth && rtdb) return { auth, rtdb };
            let activeConfig = DEFAULT_FIREBASE_CONFIG;
            try {
                const res = await fetch('/api/firebase-config');
                if (res.ok) {
                    const payload = await res.json();
                    if (payload.configured && payload.config) {
                        activeConfig = payload.config;
                    } else if (payload.configured === false) {
                        return { auth: null, rtdb: null };
                    }
                }
            } catch (e) {
                console.warn('Using bundled Firebase config fallback:', e.message);
            }
            try {
                if (activeConfig && typeof firebase !== 'undefined') {
                    if (!firebase.apps.length) {
                        firebase.initializeApp(activeConfig);
                    }
                    auth = firebase.auth();
                    rtdb = firebase.database();
                    return { auth, rtdb };
                }
            } catch (e) {
                console.warn('Firebase init error, using local server API:', e.message);
            }
            return { auth: null, rtdb: null };
        }

        // Validate binary ZIP signatures: Local File Header (PK\x03\x04) + End of Central Directory (PK\x05\x06)
        function isValidZipBytes(bytes) {
            if (!bytes || bytes.length < 22) return false;
            if (bytes[0] !== 0x50 || bytes[1] !== 0x4b || bytes[2] !== 0x03 || bytes[3] !== 0x04) {
                return false;
            }
            const searchStart = Math.max(0, bytes.length - 65557);
            for (let i = bytes.length - 22; i >= searchStart; i--) {
                if (bytes[i] === 0x50 && bytes[i + 1] === 0x4b && bytes[i + 2] === 0x05 && bytes[i + 3] === 0x06) {
                    return true;
                }
            }
            return false;
        }

        function decodeBase64ToBytes(base64) {
            const binaryStr = window.atob(base64);
            const len = binaryStr.length;
            const bytes = new Uint8Array(len);
            for (let i = 0; i < len; i++) {
                bytes[i] = binaryStr.charCodeAt(i);
            }
            return bytes;
        }

        // Resilient 3-channel Extension ZIP downloader (works on Vercel Edge CDN, Vercel API, and local/iframe preview)
        async function downloadExtensionZip(version = '4.3') {
            const filename = `fb-tool-ext-v${version}.zip`;
            const cacheBust = `v=${encodeURIComponent(version)}&t=${Date.now()}`;
            let zipBytes = null;

            // Channel 1 (Primary): Direct static file on CDN / web root (zero serverless overhead on Vercel)
            try {
                const res = await fetch(`/ext-download/fb-tool-ext.zip?${cacheBust}`, {
                    credentials: 'include',
                    cache: 'no-store',
                });
                if (res.ok) {
                    const candidate = new Uint8Array(await res.arrayBuffer());
                    if (isValidZipBytes(candidate)) {
                        zipBytes = candidate;
                    }
                }
            } catch (_) {}

            // Channel 2 (Fallback): JSON Base64 API (guarded by Content-Type to prevent JSON parse errors on 500 text/HTML)
            if (!zipBytes) {
                try {
                    const apiRes = await fetch(`/api/extension-download?format=base64&${cacheBust}`, {
                        credentials: 'include',
                        cache: 'no-store',
                    });
                    const contentType = (apiRes.headers.get('content-type') || '').toLowerCase();
                    if (apiRes.ok && contentType.includes('application/json')) {
                        const payload = await apiRes.json();
                        if (payload && payload.ok && typeof payload.base64 === 'string') {
                            const decoded = decodeBase64ToBytes(payload.base64);
                            if (isValidZipBytes(decoded)) {
                                zipBytes = decoded;
                            }
                        }
                    }
                } catch (_) {}
            }

            // Channel 3 (Fallback): Direct Binary API stream
            if (!zipBytes) {
                try {
                    const binRes = await fetch(`/api/extension-download?${cacheBust}`, {
                        credentials: 'include',
                        cache: 'no-store',
                    });
                    if (binRes.ok) {
                        const candidate = new Uint8Array(await binRes.arrayBuffer());
                        if (isValidZipBytes(candidate)) {
                            zipBytes = candidate;
                        }
                    }
                } catch (_) {}
            }

            if (!zipBytes) {
                throw new Error(`Không thể tải gói Extension v${version} hợp lệ. Vui lòng thử tải lại trang.`);
            }

            const blob = new Blob([zipBytes], { type: 'application/zip' });
            const blobUrl = URL.createObjectURL(blob);
            const link = document.createElement('a');
            link.href = blobUrl;
            link.download = filename;
            link.style.display = 'none';
            document.body.appendChild(link);
            link.click();
            document.body.removeChild(link);
            setTimeout(() => URL.revokeObjectURL(blobUrl), 5000);

            return {
                filename,
                sizeBytes: zipBytes.length,
                kb: Math.max(1, Math.round(zipBytes.length / 1024)),
            };
        }

        // ========================================
        // Contexts & Global State
        // ========================================
        const ThemeContext = createContext(null);
        const LanguageContext = createContext(null);
        const AppContext = createContext(null);
        const GoogleAuthContext = createContext(null);

        const storage = {
            getUserPrefix: () => {
                try {
                    const uStr = localStorage.getItem('google_user');
                    if (uStr) {
                        const u = JSON.parse(uStr);
                        if (u && u.sub) {
                            return u.sub + '_';
                        }
                    }
                } catch(e) {}
                return '';
            },
            get: (key, defaultValue) => {
                try {
                    const globalKeys = ['google_user', 'subscription', 'theme', 'lang', 'active_page', 'sidebar_collapsed', 'extension_status'];
                    const finalKey = globalKeys.includes(key) ? key : (storage.getUserPrefix() + key);
                    const item = localStorage.getItem(finalKey);
                    return item ? JSON.parse(item) : defaultValue;
                } catch (e) { return defaultValue; }
            },
            set: (key, value) => {
                try {
                    const globalKeys = ['google_user', 'subscription', 'theme', 'lang', 'active_page', 'sidebar_collapsed', 'extension_status'];
                    const finalKey = globalKeys.includes(key) ? key : (storage.getUserPrefix() + key);
                    localStorage.setItem(finalKey, JSON.stringify(value));
                } catch (e) {
                    console.warn('localStorage.setItem failed for key:', key, e.message);
                }
            },
            remove: (key) => {
                const globalKeys = ['google_user', 'subscription', 'theme', 'lang', 'active_page', 'sidebar_collapsed', 'extension_status'];
                const finalKey = globalKeys.includes(key) ? key : (storage.getUserPrefix() + key);
                localStorage.removeItem(finalKey);
            }
        };

        // IndexedDB helper for large data (images) — avoids localStorage 5MB quota
        const imageDB = {
            DB_NAME: 'AutoPostProDB',
            STORE_NAME: 'images',
            DB_VERSION: 1,
            _open() {
                return new Promise((resolve, reject) => {
                    const req = indexedDB.open(this.DB_NAME, this.DB_VERSION);
                    req.onupgradeneeded = (e) => {
                        const db = e.target.result;
                        if (!db.objectStoreNames.contains(this.STORE_NAME)) {
                            db.createObjectStore(this.STORE_NAME);
                        }
                    };
                    req.onsuccess = () => resolve(req.result);
                    req.onerror = () => reject(req.error);
                });
            },
            _getKey() {
                return storage.getUserPrefix() + 'fb_post_images';
            },
            async save(images) {
                try {
                    const db = await this._open();
                    const tx = db.transaction(this.STORE_NAME, 'readwrite');
                    tx.objectStore(this.STORE_NAME).put(images, this._getKey());
                    await new Promise((resolve, reject) => {
                        tx.oncomplete = resolve;
                        tx.onerror = () => reject(tx.error);
                    });
                    db.close();
                } catch (e) {
                    console.warn('imageDB.save failed:', e.message);
                }
            },
            async load() {
                try {
                    const db = await this._open();
                    const tx = db.transaction(this.STORE_NAME, 'readonly');
                    const req = tx.objectStore(this.STORE_NAME).get(this._getKey());
                    const result = await new Promise((resolve, reject) => {
                        req.onsuccess = () => resolve(req.result);
                        req.onerror = () => reject(req.error);
                    });
                    db.close();
                    return result || [];
                } catch (e) {
                    console.warn('imageDB.load failed:', e.message);
                    return [];
                }
            },
            async clear() {
                try {
                    const db = await this._open();
                    const tx = db.transaction(this.STORE_NAME, 'readwrite');
                    tx.objectStore(this.STORE_NAME).delete(this._getKey());
                    await new Promise((resolve, reject) => {
                        tx.oncomplete = resolve;
                        tx.onerror = () => reject(tx.error);
                    });
                    db.close();
                } catch (e) {
                    console.warn('imageDB.clear failed:', e.message);
                }
            }
        };

        const translations = {
            vi: {
                app_name: 'AutoPost Pro',
                dashboard: 'Dashboard',
                new_campaign: 'Chiến dịch mới',
                campaign_desc: 'Thiết lập nội dung và cấu hình tự động đăng bài lên nhóm Facebook.',
                system_active: 'Hệ thống hoạt động',
                login_fb: 'Đăng nhập Facebook',
                logout: 'Đăng xuất',
                editor_title: 'Soạn Thảo Nội Dung',
                gen_gemini: 'Gen với Gemini',
                gen_generating: 'Đang tạo...',
                prompt_label: 'Prompt cho Gemini',
                prompt_select: '-- Chọn prompt có sẵn --',
                custom_prompt: 'Tự nhập prompt...',
                image_label: 'Hình ảnh đính kèm',
                drag_drop: 'Kéo thả ảnh hoặc tải lên',
                spin_content: 'AI chống spam từng nhóm',
                spin_desc: 'Tự động viết bài chuyên nghiệp khác biệt cho mỗi nhóm khi đăng',
                groups_title: 'Nhóm Facebook',
                scan_groups: 'Quét Nhóm từ Facebook',
                scanning: 'Đang quét...',
                search_placeholder: 'Tìm kiếm nhóm...',
                selected: 'Đã chọn:',
                select_all: 'Chọn tất cả',
                deselect_all: 'Bỏ chọn tất cả',
                start_post: 'Bắt đầu đăng',
                posting: 'Đang đăng...',
                progress_title: 'Kết Quả Đăng Bài',
                progress: 'Tiến độ:',
                stop: 'Dừng lại',
                ideas_title: 'Ý tưởng & Prompts đã lưu',
                add_idea: 'Thêm ý tưởng',
                no_ideas: 'Chưa có ý tưởng nào. Nhấn "Thêm ý tưởng" để lưu lại.',
                settings_delay: 'Posting Delays',
                min_sec: 'Min (giây)',
                max_sec: 'Max (giây)',
                settings_gemini: 'Gemini AI',
                api_key: 'Gemini API Key',
                model: 'Model',
                get_api_key: 'Lấy API Key',
                save: 'Lưu',
                cancel: 'Hủy',
                title: 'Tiêu đề',
                content: 'Nội dung / Prompt',
                toast_success: 'Thành công',
                toast_error: 'Lỗi',
                toast_warning: 'Cảnh báo',
                toast_info: 'Thông tin',
                // Page Posts Feature
                tab_groups: 'Nhóm',
                tab_page_posts: 'Bài viết trang',
                page_posts_title: 'Bài viết từ Trang',
                page_url_placeholder: 'Nhập URL trang Facebook...',
                scan_page_posts: 'Quét bài viết',
                scanning_posts: 'Đang quét...',
                share_selected: 'Chia sẻ bài đã chọn',
                no_posts_found: 'Chưa có bài viết nào',
                select_posts: 'Chọn bài viết để chia sẻ',
                post_shared: 'Đã chia sẻ thành công',
                sharing: 'Đang chia sẻ...',
                // Sidebar Navigation
                nav_post: 'Đăng bài',
                nav_share: 'Chia sẻ',
                nav_post_desc: 'Đăng nội dung mới lên nhóm',
                nav_share_desc: 'Chia sẻ bài viết từ trang',
                your_pages: 'Pages của bạn',
                or_enter_url: 'Hoặc nhập URL',
                fetch_pages: 'Lấy danh sách Pages',
                select_page: 'Chọn Page để quét bài viết',
                // Subscription
                nav_subscription: 'Gói dịch vụ',
                nav_subscription_desc: 'Quản lý gói & gia hạn',
                sub_title: 'Chọn Gói Dịch Vụ',
                sub_desc: 'Nâng cấp để sử dụng đầy đủ tính năng AutoPost Pro',
                sub_free: 'Miễn phí',
                sub_pro: 'Pro',
                sub_enterprise: 'Enterprise',
                sub_month: 'tháng',
                sub_current_plan: 'Gói hiện tại',
                sub_upgrade: 'Nâng cấp ngay',
                sub_renew: 'Gia hạn',
                sub_expired: 'Đã hết hạn',
                sub_active: 'Đang hoạt động',
                sub_days_left: 'ngày còn lại',
                sub_login_google: 'Đăng nhập Google để sử dụng',
                sub_login_google_desc: 'Bạn cần đăng nhập bằng tài khoản Google để quản lý gói dịch vụ',
                sub_logout_google: 'Đăng xuất Google',
                sub_features_free: 'Đăng 5 bài/ngày|3 nhóm tối đa|Không có AI rewrite',
                sub_features_pro: 'Đăng không giới hạn|Nhóm không giới hạn|AI rewrite nội dung|Hỗ trợ ưu tiên',
                sub_features_ent: 'Tất cả tính năng Pro|Multi-account|API access|Hỗ trợ 24/7 riêng',
                sub_contact: 'Liên hệ',
                sub_require_login: 'Vui lòng đăng nhập Google để sử dụng tính năng này',
                sub_expire_date: 'Ngày hết hạn',
                sub_plan_info: 'Thông tin gói',
                sub_history: 'Lịch sử gia hạn',
                sub_no_history: 'Chưa có lịch sử gia hạn',
                sub_payment_method: 'Phương thức thanh toán',
                sub_bank_transfer: 'Chuyển khoản ngân hàng',
                sub_confirm_payment: 'Xác nhận đã thanh toán',
                sub_pending: 'Đang chờ xác nhận',
                sub_approved: 'Đã duyệt',
                onboarding_title: 'Hoàn tất thiết lập',
                onboarding_subtitle: 'Vui lòng hoàn thành các bước bên dưới để bắt đầu sử dụng FBTool',
                step_login: 'Đăng nhập Google',
                step_subscription: 'Kiểm tra gói dịch vụ',
                step_facebook: 'Kết nối Facebook',
                step_groups: 'Quét danh sách nhóm',
                step_done: 'Sẵn sàng sử dụng',
                btn_continue: 'Tiếp tục',
                btn_start_now: 'Bắt đầu ngay',
                btn_connect_fb: 'Kết nối Facebook',
                btn_scan_groups: 'Quét nhóm ngay',
                sub_status_active: 'Đã kích hoạt',
                sub_status_free: 'Chưa có gói (Free)',
                sub_status_expired: 'Hết hạn',
                // Extension Download
                step_extension: 'Cài đặt Extension',
                ext_download_title: 'Tải & Cài đặt Extension',
                ext_download_desc: 'Extension là bộ não giúp FBTool tương tác với Facebook. Bạn cần cài đặt trước khi sử dụng.',
                ext_download_btn: 'Tải Extension (.zip)',
                ext_download_recheck: 'Kiểm tra lại',
                ext_download_checking: 'Đang kiểm tra...',
                ext_guide_title: 'Hướng dẫn cài đặt',
                ext_guide_step1: 'Tải file .zip bên trên',
                ext_guide_step2: 'Giải nén file .zip',
                ext_guide_step3: 'Mở Chrome, vào chrome://extensions',
                ext_guide_step4: 'Bật "Developer mode" (Chế độ nhà phát triển)',
                ext_guide_step5: 'Nhấn "Load unpacked" → chọn thư mục đã giải nén',
                ext_guide_step6: 'Quay lại trang này và nhấn "Kiểm tra lại"'
            },
            en: {
                app_name: 'AutoPost Pro',
                dashboard: 'Dashboard',
                new_campaign: 'New Campaign',
                campaign_desc: 'Setup content and configuration for auto-posting to Facebook groups.',
                system_active: 'System Active',
                login_fb: 'Login Facebook',
                logout: 'Logout',
                editor_title: 'Content Editor',
                gen_gemini: 'Gen with Gemini',
                gen_generating: 'Generating...',
                prompt_label: 'Gemini Prompt',
                prompt_select: '-- Select preset --',
                custom_prompt: 'Custom prompt...',
                image_label: 'Attached Images',
                drag_drop: 'Drag & drop or upload',
                spin_content: 'AI Anti-Spam per Group',
                spin_desc: 'Automatically craft a distinct professional post for every group',
                groups_title: 'Facebook Groups',
                scan_groups: 'Scan Groups',
                scanning: 'Scanning...',
                search_placeholder: 'Search groups...',
                selected: 'Selected:',
                select_all: 'Select All',
                deselect_all: 'Deselect All',
                start_post: 'Start Posting',
                posting: 'Posting...',
                progress_title: 'Posting Results',
                progress: 'Progress:',
                stop: 'Stop',
                ideas_title: 'Saved Ideas & Prompts',
                add_idea: 'Add Idea',
                no_ideas: 'No ideas yet. Click "Add Idea" to save one.',
                settings_delay: 'Posting Delays',
                min_sec: 'Min (sec)',
                max_sec: 'Max (sec)',
                settings_gemini: 'Gemini AI',
                api_key: 'Gemini API Key',
                model: 'Model',
                get_api_key: 'Get API Key',
                save: 'Save',
                cancel: 'Cancel',
                title: 'Title',
                content: 'Content / Prompt',
                toast_success: 'Success',
                toast_error: 'Error',
                toast_warning: 'Warning',
                toast_info: 'Info',
                // Page Posts Feature
                tab_groups: 'Groups',
                tab_page_posts: 'Page Posts',
                page_posts_title: 'Posts from Page',
                page_url_placeholder: 'Enter Facebook Page URL...',
                scan_page_posts: 'Scan Posts',
                scanning_posts: 'Scanning...',
                share_selected: 'Share Selected',
                no_posts_found: 'No posts found',
                select_posts: 'Select posts to share',
                post_shared: 'Shared successfully',
                sharing: 'Sharing...',
                // Sidebar Navigation
                nav_post: 'Create Post',
                nav_share: 'Share Posts',
                nav_post_desc: 'Create new posts to groups',
                nav_share_desc: 'Share posts from Pages',
                your_pages: 'Your Pages',
                or_enter_url: 'Or enter URL',
                fetch_pages: 'Fetch Pages',
                select_page: 'Select a Page to scan posts',
                // Subscription
                nav_subscription: 'Subscription',
                nav_subscription_desc: 'Manage plans & renew',
                sub_title: 'Choose Your Plan',
                sub_desc: 'Upgrade to unlock all AutoPost Pro features',
                sub_free: 'Free',
                sub_pro: 'Pro',
                sub_enterprise: 'Enterprise',
                sub_month: 'month',
                sub_current_plan: 'Current Plan',
                sub_upgrade: 'Upgrade Now',
                sub_renew: 'Renew',
                sub_expired: 'Expired',
                sub_active: 'Active',
                sub_days_left: 'days left',
                sub_login_google: 'Sign in with Google',
                sub_login_google_desc: 'You need to sign in with Google to manage subscriptions',
                sub_logout_google: 'Sign out Google',
                sub_features_free: '5 posts/day|3 groups max|No AI rewrite',
                sub_features_pro: 'Unlimited posts|Unlimited groups|AI content rewrite|Priority support',
                sub_features_ent: 'All Pro features|Multi-account|API access|Dedicated 24/7 support',
                sub_contact: 'Contact',
                sub_require_login: 'Please sign in with Google to use this feature',
                sub_expire_date: 'Expiry Date',
                sub_plan_info: 'Plan Info',
                sub_history: 'Renewal History',
                sub_no_history: 'No renewal history',
                sub_payment_method: 'Payment Method',
                sub_bank_transfer: 'Bank Transfer',
                sub_confirm_payment: 'Confirm Payment',
                sub_pending: 'Pending',
                sub_approved: 'Approved',
                onboarding_title: 'Complete Setup',
                onboarding_subtitle: 'Please complete the following steps to start using FBTool',
                step_login: 'Google Login',
                step_subscription: 'Check Subscription',
                step_facebook: 'Connect Facebook',
                step_groups: 'Scan Groups',
                step_done: 'Ready to use',
                btn_continue: 'Continue',
                btn_start_now: 'Start Now',
                btn_connect_fb: 'Connect Facebook',
                btn_scan_groups: 'Scan Groups Now',
                sub_status_active: 'Active',
                sub_status_free: 'Free Plan',
                sub_status_expired: 'Expired',
                // Extension Download
                step_extension: 'Install Extension',
                ext_download_title: 'Download & Install Extension',
                ext_download_desc: 'The extension is the brain that helps FBTool interact with Facebook. You need to install it first.',
                ext_download_btn: 'Download Extension (.zip)',
                ext_download_recheck: 'Re-check',
                ext_download_checking: 'Checking...',
                ext_guide_title: 'Installation Guide',
                ext_guide_step1: 'Download the .zip file above',
                ext_guide_step2: 'Unzip the .zip file',
                ext_guide_step3: 'Open Chrome, go to chrome://extensions',
                ext_guide_step4: 'Enable "Developer mode"',
                ext_guide_step5: 'Click "Load unpacked" → select the unzipped folder',
                ext_guide_step6: 'Return to this page and click "Re-check"'
            }
        };

        // ========================================
        // Component Definitions
        // ========================================
        function SettingsDelay({ delayMin, setDelayMin, delayMax, setDelayMax, postingCountdown, postMode, setPostMode, t }) {
            const hasCountdown = postingCountdown && postingCountdown.current > 0;
            return (
                <div className={`relative bg-card-light dark:bg-slate-800 rounded-2xl sm:rounded-3xl shadow-card ring-1 ring-border-light/50 p-4 sm:p-6 flex flex-col justify-between hover:shadow-soft transition-all duration-500 overflow-hidden ${hasCountdown ? 'ring-2 ring-primary bg-gradient-to-br from-indigo-50/50 to-purple-50/30 dark:from-indigo-950/20 dark:to-purple-950/20' : ''}`}>
                    {hasCountdown && (
                        <div className="absolute inset-0 bg-primary/[0.02] dark:bg-primary/[0.05] animate-pulse pointer-events-none" />
                    )}
                    <div>
                        <div className="flex items-center justify-between mb-4 sm:mb-5">
                             <div className="flex items-center gap-2.5 sm:gap-3">
                                <div className={`p-1.5 rounded-md transition-colors duration-300 ${hasCountdown ? 'bg-rose-500 text-white animate-bounce' : 'bg-indigo-50 dark:bg-indigo-900/30 text-indigo-600 dark:text-indigo-400'}`}>
                                    <span className="material-symbols-outlined text-[20px]">{hasCountdown ? 'alarm_on' : 'timer'}</span>
                                </div>
                                <h3 className="font-semibold text-sm sm:text-base text-text-main dark:text-white">{t('settings_delay')}</h3>
                            </div>
                            {hasCountdown && (
                                <span className="inline-flex px-2 py-0.5 rounded-full text-[9px] font-black uppercase tracking-wider bg-rose-500 text-white animate-pulse">
                                    Đang chờ đăng...
                                </span>
                            )}
                        </div>

                        {hasCountdown ? (
                            <div className="flex flex-col items-center justify-center py-4 mb-4 relative">
                                <div className="relative flex items-center justify-center w-24 h-24">
                                    <svg className="w-full h-full transform -rotate-90">
                                        <circle 
                                            cx="48" 
                                            cy="48" 
                                            r="40" 
                                            stroke="currentColor" 
                                            strokeWidth="6" 
                                            className="text-slate-100 dark:text-slate-700" 
                                            fill="transparent" 
                                        />
                                        <circle 
                                            cx="48" 
                                            cy="48" 
                                            r="40" 
                                            stroke="currentColor" 
                                            strokeWidth="6" 
                                            className="text-primary transition-all duration-1000" 
                                            fill="transparent" 
                                            strokeDasharray={251.2}
                                            strokeDashoffset={251.2 - (251.2 * postingCountdown.current) / postingCountdown.total}
                                        />
                                    </svg>
                                    <div className="absolute flex flex-col items-center justify-center">
                                        <span className="text-3xl font-black text-text-main dark:text-white font-mono animate-pulse">
                                            {postingCountdown.current}
                                        </span>
                                        <span className="text-[8px] font-extrabold uppercase tracking-widest text-text-secondary">giây</span>
                                    </div>
                                </div>
                                <div className="mt-4 text-center">
                                    <p className="text-xs font-semibold text-text-main dark:text-white">Đang đếm ngược</p>
                                    <p className="text-[10px] text-text-secondary mt-0.5 font-medium">Đợi đăng nhóm tiếp theo</p>
                                </div>
                            </div>
                        ) : (
                            <>
                                <div className="grid grid-cols-2 gap-4 mb-4">
                                    <div className="relative">
                                        <label className="block text-xxs font-bold text-text-secondary uppercase tracking-widest mb-1.5">{t('min_sec')}</label>
                                        <input
                                            type="number"
                                            min="5"
                                            value={Number.isFinite(delayMin) ? delayMin : ''}
                                            onChange={e => {
                                                const raw = e.target.value;
                                                if (raw === '') return setDelayMin('');
                                                const val = parseInt(raw, 10);
                                                setDelayMin(Number.isNaN(val) ? 10 : Math.max(5, val));
                                            }}
                                            onBlur={() => {
                                                const safeMin = Number.isFinite(Number(delayMin)) && Number(delayMin) >= 5 ? Math.floor(Number(delayMin)) : 10;
                                                setDelayMin(safeMin);
                                                storage.set('fb_delay_min', safeMin);
                                                if (!Number.isFinite(Number(delayMax)) || Number(delayMax) <= safeMin) {
                                                    const nextMax = safeMin + 30;
                                                    setDelayMax(nextMax);
                                                    storage.set('fb_delay_max', nextMax);
                                                }
                                            }}
                                            className="w-full px-3 py-2 bg-white dark:bg-slate-900 border border-border-light dark:border-slate-700 rounded-lg focus:ring-2 focus:ring-indigo-500/20 focus:border-indigo-500 font-mono text-center font-semibold text-text-main dark:text-white shadow-sm text-sm"
                                        />
                                    </div>
                                    <div className="relative">
                                        <label className="block text-xxs font-bold text-text-secondary uppercase tracking-widest mb-1.5">{t('max_sec')}</label>
                                        <input
                                            type="number"
                                            min="10"
                                            value={Number.isFinite(delayMax) ? delayMax : ''}
                                            onChange={e => {
                                                const raw = e.target.value;
                                                if (raw === '') return setDelayMax('');
                                                const val = parseInt(raw, 10);
                                                setDelayMax(Number.isNaN(val) ? 30 : Math.max(10, val));
                                            }}
                                            onBlur={() => {
                                                const safeMin = Number.isFinite(Number(delayMin)) && Number(delayMin) >= 5 ? Math.floor(Number(delayMin)) : 10;
                                                const safeMax = Number.isFinite(Number(delayMax)) && Number(delayMax) > safeMin ? Math.floor(Number(delayMax)) : safeMin + 30;
                                                setDelayMax(safeMax);
                                                storage.set('fb_delay_max', safeMax);
                                            }}
                                            className="w-full px-3 py-2 bg-white dark:bg-slate-900 border border-border-light dark:border-slate-700 rounded-lg focus:ring-2 focus:ring-indigo-500/20 focus:border-indigo-500 font-mono text-center font-semibold text-text-main dark:text-white shadow-sm text-sm"
                                        />
                                    </div>
                                </div>
                                <div className="relative mb-4">
                                    <label className="block text-xxs font-bold text-text-secondary uppercase tracking-widest mb-1.5">Chế độ đăng bài</label>
                                    <select 
                                        value={postMode || 'desktop'} 
                                        onChange={e => {
                                            const mode = e.target.value;
                                            setPostMode(mode);
                                            storage.set('fb_post_mode', mode);
                                        }} 
                                        className="w-full px-3 py-2 bg-white dark:bg-slate-900 border border-border-light dark:border-slate-700 rounded-lg focus:ring-2 focus:ring-indigo-500/20 focus:border-indigo-500 font-semibold text-text-main dark:text-white shadow-sm text-xs cursor-pointer outline-none transition-colors"
                                    >
                                        <option value="desktop">🕶️ Tab ngầm (Không chiếm màn hình - Mặc định)</option>
                                        <option value="desktop_visible">🖥️ Hiển thị tab (Gỡ lỗi trực tiếp)</option>
                                        <option value="mobile">📱 Mobile Mode (m.facebook.com — Điện thoại)</option>
                                    </select>
                                    <p className="mt-1.5 text-[11px] text-text-secondary leading-snug">
                                        {(postMode || 'desktop') === 'desktop'
                                            ? 'Tự mở tab ngầm riêng để đăng từng nhóm rồi tự đóng, không nhảy tab hay ảnh hưởng các công việc khác.'
                                            : postMode === 'desktop_visible'
                                                ? 'Hiển thị trực tiếp tab Facebook khi đăng để bạn theo dõi thao tác.'
                                                : 'Tự động đăng bài bằng giao diện m.facebook.com (hỗ trợ cả chữ + ảnh trên Lemur/Kiwi) rồi tự quay lại.'}
                                    </p>
                                </div>
                            </>
                        )}
                    </div>
                    <div className="flex items-start gap-2.5 bg-indigo-50/50 dark:bg-indigo-900/20 text-indigo-800 dark:text-indigo-300 px-3.5 py-3 rounded-lg text-xs leading-relaxed border border-indigo-100 dark:border-indigo-800/50">
                        <span className="material-symbols-outlined text-[16px] mt-0.5 shrink-0">info</span>
                        <span>Setting a random delay between <span className="font-bold">60s-300s</span> is recommended.</span>
                    </div>
                </div>
            );
        }

        const PROMPT_QUICK_TEMPLATES = [
            {
                label: 'Bán hàng chốt đơn',
                name: 'Bán hàng chốt đơn tự nhiên',
                content: `Viết lại nội dung sau thành bài bán hàng Facebook thu hút, thuyết phục tự nhiên và rõ ràng trên điện thoại.
- Mở đầu bằng một câu dẫn đánh trúng nhu cầu thực tế của khách hàng (không viết toàn chữ IN HOA).
- Trình bày các lợi ích nổi bật thành từng dòng ngắn có emoji phù hợp ở đầu dòng.
- Giữ nguyên 100% giá bán, ưu đãi, địa chỉ và SĐT/Zalo nếu bài gốc có (không tự bịa thêm).
- Kết bài bằng 1 lời mời inbox hoặc bình luận nhẹ nhàng, tự nhiên.

{{content}}`
            },
            {
                label: 'Chia sẻ hội nhóm',
                name: 'Chia sẻ thân thiện hội nhóm',
                content: `Viết lại nội dung sau theo giọng chia sẻ tự nhiên, gần gũi như thành viên thật đang kể trải nghiệm trong hội nhóm Facebook.
- Giảm cảm giác quảng cáo cứng nhắc, dùng ngôn ngữ đời thường, chân thành.
- Tách đoạn ngắn gọn dễ đọc trên điện thoại, dùng emoji tiết chế.
- Tuyệt đối giữ nguyên thông tin sự thật trong bài gốc, không bịa thêm số liên hệ hay ưu đãi.

{{content}}`
            },
            {
                label: 'Ngắn gọn thu hút',
                name: 'Ngắn gọn súc tích đọc nhanh',
                content: `Rút gọn và viết lại nội dung sau thật súc tích, bắt mắt để người lướt Facebook nắm trọn ý trong 5 giây.
- Câu mở đầu ngắn gọn, đánh thẳng trọng tâm.
- Tối đa 3–5 ý chính ngắn, mỗi ý 1 dòng riêng.
- Giữ nguyên đầy đủ thông tin quan trọng có trong bài gốc, không dùng ký tự markdown.

{{content}}`
            }
        ];

        function PromptLibraryModal({
            isOpen,
            onClose,
            savedPrompts = [],
            activePromptId = 'default',
            defaultPrompt = '',
            initialMode = 'create',
            initialTargetId = null,
            initialDraftContent = '',
            onSelectPrompt,
            onSavePrompt,
            onDeletePrompt,
            showToast
        }) {
            const [selectedViewId, setSelectedViewId] = useState('new'); // 'new' | 'default' | prompt.id
            const [nameInput, setNameInput] = useState('');
            const [contentInput, setContentInput] = useState('');
            const [searchTerm, setSearchTerm] = useState('');
            const [confirmDeleteId, setConfirmDeleteId] = useState(null);
            const textareaRef = useRef(null);

            useEffect(() => {
                if (!isOpen) return;
                setConfirmDeleteId(null);
                setSearchTerm('');

                if (initialMode === 'edit' && initialTargetId && initialTargetId !== 'default') {
                    const target = savedPrompts.find(p => p.id === initialTargetId);
                    if (target) {
                        setSelectedViewId(target.id);
                        setNameInput(target.name);
                        setContentInput(initialDraftContent || target.content);
                        return;
                    }
                }
                if (initialMode === 'manage') {
                    const activeSaved = savedPrompts.find(p => p.id === activePromptId);
                    if (activeSaved) {
                        setSelectedViewId(activeSaved.id);
                        setNameInput(activeSaved.name);
                        setContentInput(activeSaved.content);
                        return;
                    }
                    setSelectedViewId('default');
                    setNameInput('');
                    setContentInput('');
                    return;
                }
                setSelectedViewId('new');
                setNameInput('');
                setContentInput(initialDraftContent || '');
            }, [isOpen, initialMode, initialTargetId, initialDraftContent]);

            useEffect(() => {
                if (!isOpen) return;
                const onKeyDown = (e) => {
                    if (e.key === 'Escape') onClose();
                };
                window.addEventListener('keydown', onKeyDown);
                return () => window.removeEventListener('keydown', onKeyDown);
            }, [isOpen, onClose]);

            if (!isOpen) return null;

            const filteredPrompts = searchTerm.trim()
                ? savedPrompts.filter(p => {
                    const q = searchTerm.trim().toLowerCase();
                    return p.name.toLowerCase().includes(q) || p.content.toLowerCase().includes(q);
                })
                : savedPrompts;

            const isCreatingNew = selectedViewId === 'new';
            const isViewingDefault = selectedViewId === 'default';
            const editingPrompt = (!isCreatingNew && !isViewingDefault)
                ? savedPrompts.find(p => p.id === selectedViewId) || null
                : null;

            const startCreateNew = (prefillName = '', prefillContent = '') => {
                setSelectedViewId('new');
                setNameInput(prefillName);
                setContentInput(prefillContent);
                setConfirmDeleteId(null);
            };

            const selectListItem = (item) => {
                setConfirmDeleteId(null);
                if (item === 'default') {
                    setSelectedViewId('default');
                    return;
                }
                setSelectedViewId(item.id);
                setNameInput(item.name);
                setContentInput(item.content);
            };

            const insertContentPlaceholder = () => {
                const token = '{{content}}';
                const el = textareaRef.current;
                if (!el) {
                    setContentInput(prev => (prev ? `${prev}\n\n${token}` : token));
                    return;
                }
                const start = el.selectionStart ?? contentInput.length;
                const end = el.selectionEnd ?? contentInput.length;
                const next = contentInput.slice(0, start) + token + contentInput.slice(end);
                setContentInput(next);
                setTimeout(() => {
                    el.focus();
                    const caret = start + token.length;
                    el.setSelectionRange(caret, caret);
                }, 0);
            };

            const handleSubmit = (applyNow) => {
                const cleanName = nameInput.trim();
                const cleanContent = contentInput.trim();
                if (!cleanName) {
                    showToast('Vui lòng nhập tên Prompt để dễ tìm lại lần sau.', 'error');
                    return;
                }
                if (!cleanContent) {
                    showToast('Vui lòng nhập nội dung hướng dẫn cho AI.', 'error');
                    return;
                }
                const saved = onSavePrompt({
                    id: editingPrompt ? editingPrompt.id : null,
                    name: cleanName,
                    content: cleanContent,
                    applyNow
                });
                if (saved) {
                    if (applyNow) {
                        onClose();
                    } else {
                        setSelectedViewId(saved.id);
                        setNameInput(saved.name);
                        setContentInput(saved.content);
                    }
                }
            };

            const handleConfirmDelete = (id) => {
                onDeletePrompt(id);
                setConfirmDeleteId(null);
                setSelectedViewId('new');
                setNameInput('');
                setContentInput('');
            };

            return (
                <div
                    className="fixed inset-0 z-[80] flex items-center justify-center p-3 sm:p-5 bg-slate-950/55 backdrop-blur-xs"
                    onClick={onClose}
                    role="dialog"
                    aria-modal="true"
                    aria-labelledby="prompt-library-title"
                >
                    <div
                        className="w-full max-w-4xl max-h-[90dvh] bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-800 shadow-2xl flex flex-col overflow-hidden"
                        onClick={e => e.stopPropagation()}
                    >
                        {/* Modal Header */}
                        <div className="flex items-center justify-between gap-4 px-5 py-4 border-b border-slate-200 dark:border-slate-800 flex-shrink-0">
                            <div className="min-w-0">
                                <h2 id="prompt-library-title" className="text-base sm:text-lg font-bold text-slate-900 dark:text-white truncate">
                                    Thư viện Prompt AI
                                </h2>
                                <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5 truncate">
                                    Tạo, lưu và dùng lại nhiều mẫu prompt viết bài cho từng dòng sản phẩm hoặc hội nhóm
                                </p>
                            </div>
                            <button
                                type="button"
                                onClick={onClose}
                                aria-label="Đóng thư viện Prompt"
                                className="w-10 h-10 rounded-xl flex items-center justify-center text-slate-500 hover:text-slate-800 dark:text-slate-400 dark:hover:text-white hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors flex-shrink-0"
                            >
                                <span className="material-symbols-outlined text-[20px]">close</span>
                            </button>
                        </div>

                        {/* Modal Body: 2-pane responsive layout */}
                        <div className="grid grid-cols-1 md:grid-cols-12 flex-1 min-h-0 overflow-y-auto md:overflow-hidden">
                            {/* Left Pane: Saved Prompts List */}
                            <div className="md:col-span-5 border-b md:border-b-0 md:border-r border-slate-200 dark:border-slate-800 flex flex-col bg-slate-50/70 dark:bg-slate-950/40 md:min-h-0">
                                <div className="p-4 border-b border-slate-200/80 dark:border-slate-800 flex flex-col gap-2.5 flex-shrink-0">
                                    <button
                                        type="button"
                                        onClick={() => startCreateNew('', '')}
                                        className="w-full min-h-[42px] px-4 py-2 rounded-xl bg-primary hover:bg-primary-hover text-white text-xs font-semibold flex items-center justify-center gap-1.5 transition-colors whitespace-nowrap"
                                    >
                                        <span className="material-symbols-outlined text-[17px]">add</span>
                                        <span>Thêm Prompt mới</span>
                                    </button>
                                    {savedPrompts.length >= 3 && (
                                        <div className="relative">
                                            <span className="material-symbols-outlined text-[16px] text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none">search</span>
                                            <input
                                                type="text"
                                                value={searchTerm}
                                                onChange={e => setSearchTerm(e.target.value)}
                                                placeholder="Tìm nhanh prompt đã lưu..."
                                                className="w-full pl-9 pr-3 py-2 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded-xl text-xs text-slate-800 dark:text-slate-100 focus:border-primary outline-none"
                                            />
                                        </div>
                                    )}
                                </div>

                                <div className="p-3 space-y-1.5 md:flex-1 md:overflow-y-auto max-h-56 md:max-h-none overflow-y-auto">
                                    {/* Built-in Default Prompt */}
                                    <button
                                        type="button"
                                        onClick={() => selectListItem('default')}
                                        className={`w-full text-left px-3.5 py-3 rounded-xl border transition-colors ${
                                            isViewingDefault
                                                ? 'bg-white dark:bg-slate-800 border-primary/60 text-slate-900 dark:text-white'
                                                : 'bg-transparent border-transparent hover:bg-white/80 dark:hover:bg-slate-800/60 text-slate-700 dark:text-slate-300'
                                        }`}
                                    >
                                        <div className="flex items-center justify-between gap-2">
                                            <span className="text-xs font-semibold truncate">Mặc định hệ thống</span>
                                            {activePromptId === 'default' && (
                                                <span className="text-[11px] font-semibold text-emerald-600 dark:text-emerald-400 whitespace-nowrap shrink-0">
                                                    Đang dùng
                                                </span>
                                            )}
                                        </div>
                                        <p className="text-[11px] text-slate-500 dark:text-slate-400 truncate mt-1">
                                            Chống spam đa góc viết · Giữ 100% thông tin thật
                                        </p>
                                    </button>

                                    <div className="pt-2 pb-1 px-1 flex items-center justify-between text-[11px] font-medium text-slate-500 dark:text-slate-400">
                                        <span>Prompt đã lưu</span>
                                        <span className="tabular-nums">{savedPrompts.length}</span>
                                    </div>

                                    {savedPrompts.length === 0 ? (
                                        <div className="px-3.5 py-6 text-center rounded-xl border border-dashed border-slate-200 dark:border-slate-800">
                                            <p className="text-xs font-medium text-slate-600 dark:text-slate-300">Chưa có prompt nào được lưu</p>
                                            <p className="text-[11px] text-slate-400 dark:text-slate-500 mt-1 leading-relaxed">
                                                Nhập prompt ở khung bên cạnh và bấm lưu để dùng lại cho những lần sau.
                                            </p>
                                        </div>
                                    ) : filteredPrompts.length === 0 ? (
                                        <div className="px-3.5 py-5 text-center text-xs text-slate-500 dark:text-slate-400">
                                            Không tìm thấy prompt khớp với "{searchTerm}".
                                        </div>
                                    ) : (
                                        filteredPrompts.map(item => {
                                            const isSelected = selectedViewId === item.id;
                                            const isActive = activePromptId === item.id;
                                            return (
                                                <div
                                                    key={item.id}
                                                    className={`group rounded-xl border transition-colors ${
                                                        isSelected
                                                            ? 'bg-white dark:bg-slate-800 border-primary/60'
                                                            : 'bg-transparent border-transparent hover:bg-white/80 dark:hover:bg-slate-800/60'
                                                    }`}
                                                >
                                                    <button
                                                        type="button"
                                                        onClick={() => selectListItem(item)}
                                                        className="w-full text-left px-3.5 py-3"
                                                    >
                                                        <div className="flex items-center justify-between gap-2">
                                                            <span className="text-xs font-semibold text-slate-900 dark:text-white truncate">
                                                                {item.name}
                                                            </span>
                                                            {isActive && (
                                                                <span className="text-[11px] font-semibold text-emerald-600 dark:text-emerald-400 whitespace-nowrap shrink-0">
                                                                    Đang dùng
                                                                </span>
                                                            )}
                                                        </div>
                                                        <p className="text-[11px] text-slate-500 dark:text-slate-400 truncate mt-1">
                                                            {item.content.replace(/\s+/g, ' ').trim()}
                                                        </p>
                                                    </button>
                                                </div>
                                            );
                                        })
                                    )}
                                </div>
                            </div>

                            {/* Right Pane: Editor / Preview */}
                            <div className="md:col-span-7 p-4 sm:p-5 flex flex-col gap-4 md:overflow-y-auto">
                                {isViewingDefault ? (
                                    <>
                                        <div className="flex items-center justify-between gap-3">
                                            <div>
                                                <h3 className="text-sm font-bold text-slate-900 dark:text-white">Prompt mặc định hệ thống</h3>
                                                <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                                                    Tự động cân bằng bố cục sạch đẹp và không bịa thêm thông tin liên hệ.
                                                </p>
                                            </div>
                                        </div>
                                        <div className="flex-1 p-3.5 rounded-xl bg-slate-50 dark:bg-slate-950/60 border border-slate-200 dark:border-slate-800 text-xs font-mono text-slate-700 dark:text-slate-300 whitespace-pre-wrap leading-relaxed max-h-72 overflow-y-auto">
                                            {defaultPrompt}
                                        </div>
                                        <div className="flex flex-wrap items-center justify-end gap-2.5 pt-2 border-t border-slate-200 dark:border-slate-800">
                                            <button
                                                type="button"
                                                onClick={() => startCreateNew('Bản sao mặc định', defaultPrompt)}
                                                className="min-h-[40px] px-4 py-2 rounded-xl border border-slate-200 dark:border-slate-700 text-xs font-semibold text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 transition-colors whitespace-nowrap"
                                            >
                                                Tạo bản sao để chỉnh sửa
                                            </button>
                                            <button
                                                type="button"
                                                onClick={() => {
                                                    onSelectPrompt('default');
                                                    onClose();
                                                }}
                                                className="min-h-[40px] px-4 py-2 rounded-xl bg-primary hover:bg-primary-hover text-white text-xs font-semibold transition-colors whitespace-nowrap"
                                            >
                                                {activePromptId === 'default' ? 'Đang áp dụng mặc định' : 'Áp dụng Prompt mặc định'}
                                            </button>
                                        </div>
                                    </>
                                ) : (
                                    <>
                                        <div className="flex items-center justify-between gap-3">
                                            <div>
                                                <h3 className="text-sm font-bold text-slate-900 dark:text-white">
                                                    {isCreatingNew ? 'Tạo & lưu Prompt mới' : 'Chỉnh sửa Prompt đã lưu'}
                                                </h3>
                                                <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                                                    {isCreatingNew
                                                        ? 'Đặt tên ngắn gọn để lần sau chọn dùng lại trong 1 cú nhấp.'
                                                        : 'Mọi thay đổi sẽ tự động lưu lại cho các lần đăng bài tiếp theo.'}
                                                </p>
                                            </div>
                                            {editingPrompt && activePromptId !== editingPrompt.id && (
                                                <button
                                                    type="button"
                                                    onClick={() => {
                                                        onSelectPrompt(editingPrompt.id);
                                                        onClose();
                                                    }}
                                                    className="min-h-[36px] px-3 py-1.5 rounded-lg border border-primary/30 text-primary hover:bg-primary/5 text-xs font-semibold transition-colors whitespace-nowrap shrink-0"
                                                >
                                                    Chọn dùng ngay
                                                </button>
                                            )}
                                        </div>

                                        <div className="flex flex-col gap-1.5">
                                            <label htmlFor="prompt-name-input" className="text-xs font-semibold text-slate-700 dark:text-slate-200">
                                                Tên Prompt
                                            </label>
                                            <input
                                                id="prompt-name-input"
                                                type="text"
                                                maxLength={80}
                                                value={nameInput}
                                                onChange={e => setNameInput(e.target.value)}
                                                placeholder="Ví dụ: Chốt đơn mỹ phẩm, Review đồ gia dụng, Chia sẻ nhẹ nhàng..."
                                                className="w-full px-3.5 py-2.5 bg-white dark:bg-slate-950 border border-slate-200 dark:border-slate-700 rounded-xl text-sm text-slate-900 dark:text-white focus:ring-2 focus:ring-primary/20 focus:border-primary outline-none"
                                            />
                                        </div>

                                        {isCreatingNew && !contentInput.trim() && (
                                            <div className="flex flex-col gap-1.5">
                                                <span className="text-[11px] font-medium text-slate-500 dark:text-slate-400">
                                                    Hoặc chọn nhanh mẫu khởi đầu để chỉnh theo ý bạn:
                                                </span>
                                                <div className="flex flex-wrap gap-2">
                                                    {PROMPT_QUICK_TEMPLATES.map((tpl) => (
                                                        <button
                                                            key={tpl.label}
                                                            type="button"
                                                            onClick={() => {
                                                                if (!nameInput.trim()) setNameInput(tpl.name);
                                                                setContentInput(tpl.content);
                                                            }}
                                                            className="px-3 py-1.5 rounded-lg bg-slate-100 hover:bg-slate-200/80 dark:bg-slate-800 dark:hover:bg-slate-700 text-xs font-medium text-slate-700 dark:text-slate-200 transition-colors whitespace-nowrap"
                                                        >
                                                            + {tpl.label}
                                                        </button>
                                                    ))}
                                                </div>
                                            </div>
                                        )}

                                        <div className="flex flex-col gap-1.5 flex-1">
                                            <div className="flex items-center justify-between gap-2">
                                                <label htmlFor="prompt-content-textarea" className="text-xs font-semibold text-slate-700 dark:text-slate-200">
                                                    Nội dung yêu cầu cho AI
                                                </label>
                                                <button
                                                    type="button"
                                                    onClick={insertContentPlaceholder}
                                                    className="text-[11px] font-semibold text-primary hover:underline whitespace-nowrap"
                                                >
                                                    + Chèn {'{{content}}'}
                                                </button>
                                            </div>
                                            <textarea
                                                ref={textareaRef}
                                                id="prompt-content-textarea"
                                                value={contentInput}
                                                onChange={e => setContentInput(e.target.value)}
                                                rows={7}
                                                placeholder="Viết yêu cầu chi tiết cho AI (giọng văn, đối tượng đọc, cách mở bài, kêu gọi tương tác...). Hệ thống sẽ tự đưa nội dung bài gốc của bạn vào để AI viết lại."
                                                className="w-full flex-1 min-h-[168px] px-3.5 py-2.5 bg-white dark:bg-slate-950 border border-slate-200 dark:border-slate-700 rounded-xl text-xs sm:text-[13px] leading-relaxed text-slate-900 dark:text-slate-100 focus:ring-2 focus:ring-primary/20 focus:border-primary outline-none resize-y"
                                            />
                                            <p className="text-[11px] text-slate-500 dark:text-slate-400">
                                                Mẹo: Không bắt buộc nhập <span className="font-mono text-slate-700 dark:text-slate-300">{'{{content}}'}</span> — nếu để trống biến này, AI sẽ tự động nối nội dung bài viết của bạn vào cuối prompt.
                                            </p>
                                        </div>

                                        {/* Footer Actions */}
                                        <div className="flex flex-wrap items-center justify-between gap-3 pt-3 border-t border-slate-200 dark:border-slate-800">
                                            <div>
                                                {editingPrompt && (
                                                    confirmDeleteId === editingPrompt.id ? (
                                                        <div className="flex items-center gap-2">
                                                            <span className="text-xs font-medium text-rose-600 dark:text-rose-400">Xóa prompt này?</span>
                                                            <button
                                                                type="button"
                                                                onClick={() => handleConfirmDelete(editingPrompt.id)}
                                                                className="min-h-[36px] px-3 py-1 rounded-lg bg-rose-600 hover:bg-rose-700 text-white text-xs font-semibold transition-colors whitespace-nowrap"
                                                            >
                                                                Xác nhận xóa
                                                            </button>
                                                            <button
                                                                type="button"
                                                                onClick={() => setConfirmDeleteId(null)}
                                                                className="min-h-[36px] px-2.5 py-1 rounded-lg text-xs font-medium text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 whitespace-nowrap"
                                                            >
                                                                Hủy
                                                            </button>
                                                        </div>
                                                    ) : (
                                                        <button
                                                            type="button"
                                                            onClick={() => setConfirmDeleteId(editingPrompt.id)}
                                                            className="min-h-[40px] px-3 py-2 rounded-xl text-xs font-semibold text-rose-600 dark:text-rose-400 hover:bg-rose-50 dark:hover:bg-rose-950/30 inline-flex items-center gap-1 transition-colors whitespace-nowrap"
                                                        >
                                                            <span className="material-symbols-outlined text-[16px]">delete</span>
                                                            <span>Xóa</span>
                                                        </button>
                                                    )
                                                )}
                                            </div>

                                            <div className="flex items-center gap-2 ml-auto">
                                                <button
                                                    type="button"
                                                    onClick={() => handleSubmit(false)}
                                                    className="min-h-[40px] px-4 py-2 rounded-xl border border-slate-200 dark:border-slate-700 text-xs font-semibold text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 transition-colors whitespace-nowrap"
                                                >
                                                    {isCreatingNew ? 'Chỉ lưu' : 'Lưu thay đổi'}
                                                </button>
                                                <button
                                                    type="button"
                                                    onClick={() => handleSubmit(true)}
                                                    className="min-h-[40px] px-4 py-2 rounded-xl bg-primary hover:bg-primary-hover text-white text-xs font-semibold inline-flex items-center gap-1.5 transition-colors whitespace-nowrap"
                                                >
                                                    <span className="material-symbols-outlined text-[16px]">check</span>
                                                    <span>{isCreatingNew ? 'Lưu & Áp dụng' : 'Lưu & Dùng ngay'}</span>
                                                </button>
                                            </div>
                                        </div>
                                    </>
                                )}
                            </div>
                        </div>
                    </div>
                </div>
            );
        }

        function SettingsAI({ model, setModel, writingStyle, setWritingStyle, customPrompt, setCustomPrompt, defaultPrompt, savedPrompts = [], activePromptId = 'default', onSelectPrompt, onOpenPromptModal, onSavePrompt, t, addLog, showToast }) {
            const [isTesting, setIsTesting] = useState(false);
            const [showPromptEditor, setShowPromptEditor] = useState(false);

            const activeSavedPrompt = savedPrompts.find(p => p.id === activePromptId) || null;
            const hasUnsavedDiff = activeSavedPrompt
                ? customPrompt.trim() !== activeSavedPrompt.content.trim()
                : customPrompt.trim() !== defaultPrompt.trim();

            return (
                <div className="bg-card-light dark:bg-slate-800 rounded-2xl sm:rounded-3xl shadow-card ring-1 ring-border-light/50 p-4 sm:p-6 relative overflow-hidden group hover:shadow-soft transition-shadow duration-300">
                    <div className="flex items-center gap-2.5 sm:gap-3 mb-4 sm:mb-5">
                        <div className="p-1.5 bg-purple-50 dark:bg-purple-900/30 rounded-md text-purple-600 dark:text-purple-400">
                            <span className="material-symbols-outlined text-[20px]">auto_awesome</span>
                        </div>
                        <div className="min-w-0">
                            <h3 className="font-semibold text-sm sm:text-base text-text-main dark:text-white truncate">{t('settings_gemini')}</h3>
                            <p className="text-[11px] text-emerald-600 dark:text-emerald-400 font-medium truncate">AI máy chủ · Chống spam đa góc viết</p>
                        </div>
                    </div>

                    <div className="flex flex-col gap-3 mb-4">
                        <div className="flex flex-col">
                            <label htmlFor="gemini-model-select" className="text-xs font-semibold text-text-secondary mb-1.5">{t('model')}</label>
                            <select
                                id="gemini-model-select"
                                value={['gemini-4-hydrogen', 'gemini-3.1-flash-lite'].includes(model) ? model : 'gemini-3.1-flash-lite'}
                                onChange={e => setModel(e.target.value)}
                                className="w-full px-3 py-2 bg-white dark:bg-slate-900 border border-border-light dark:border-slate-700 rounded-xl text-xs font-medium text-text-main dark:text-gray-200 focus:ring-2 focus:ring-purple-500/20 focus:border-purple-500 outline-none cursor-pointer"
                            >
                                <option value="gemini-3.1-flash-lite">Gemini 3.1 Flash Lite (Khuyên dùng trên Vercel · Siêu nhanh)</option>
                                <option value="gemini-4-hydrogen">Gemini 4 Hydrogen (Cân bằng chất lượng)</option>
                            </select>
                        </div>

                        <div className="flex flex-col">
                            <label htmlFor="ai-writing-style-select" className="text-xs font-semibold text-text-secondary mb-1.5">Phong cách viết bài AI</label>
                            <select
                                id="ai-writing-style-select"
                                value={writingStyle || 'auto'}
                                onChange={e => setWritingStyle(e.target.value)}
                                className="w-full px-3 py-2 bg-white dark:bg-slate-900 border border-border-light dark:border-slate-700 rounded-xl text-xs font-medium text-text-main dark:text-gray-200 focus:ring-2 focus:ring-purple-500/20 focus:border-purple-500 outline-none cursor-pointer"
                            >
                                <option value="auto">Đa dạng tự động (Chống spam tối đa · 8 góc viết)</option>
                                <option value="professional">Chuyên nghiệp &amp; Cao cấp</option>
                                <option value="friendly">Thân thiện cộng đồng (Tự nhiên trong nhóm)</option>
                                <option value="promo">Chốt đơn &amp; Ưu đãi mạnh</option>
                                <option value="concise">Ngắn gọn súc tích (Chuẩn đọc trên di động)</option>
                            </select>
                        </div>
                    </div>

                    <div className="mb-4 pt-3 border-t border-border-light/50 space-y-2.5">
                        <div className="flex items-center justify-between gap-2">
                            <label htmlFor="settings-saved-prompt-select" className="text-xs font-semibold text-text-secondary">
                                Prompt viết lại AI
                            </label>
                            <button
                                type="button"
                                onClick={() => onOpenPromptModal && onOpenPromptModal('create', null, '')}
                                className="text-xs font-semibold text-primary hover:underline inline-flex items-center gap-1 whitespace-nowrap"
                            >
                                <span className="material-symbols-outlined text-[15px]">add_circle</span>
                                <span>Thêm &amp; lưu Prompt</span>
                            </button>
                        </div>

                        <div className="flex items-center gap-2">
                            <select
                                id="settings-saved-prompt-select"
                                value={activeSavedPrompt ? activeSavedPrompt.id : 'default'}
                                onChange={e => onSelectPrompt && onSelectPrompt(e.target.value)}
                                className="flex-1 min-w-0 px-3 py-2 bg-white dark:bg-slate-900 border border-border-light dark:border-slate-700 rounded-xl text-xs font-medium text-text-main dark:text-gray-200 focus:ring-2 focus:ring-purple-500/20 focus:border-purple-500 outline-none cursor-pointer"
                            >
                                <option value="default">Mặc định hệ thống</option>
                                {savedPrompts.map(p => (
                                    <option key={p.id} value={p.id}>{p.name}</option>
                                ))}
                            </select>
                            <button
                                type="button"
                                onClick={() => onOpenPromptModal && onOpenPromptModal('manage', activeSavedPrompt ? activeSavedPrompt.id : null, '')}
                                title="Mở thư viện Prompt đã lưu"
                                className="min-h-[36px] px-2.5 py-1.5 rounded-xl border border-border-light dark:border-slate-700 bg-white dark:bg-slate-900 text-xs font-semibold text-text-secondary hover:text-primary hover:border-primary/40 transition-colors whitespace-nowrap shrink-0 tabular-nums"
                            >
                                Thư viện ({savedPrompts.length})
                            </button>
                        </div>

                        <div className="flex items-center justify-between gap-2 pt-0.5">
                            <button
                                type="button"
                                onClick={() => setShowPromptEditor(!showPromptEditor)}
                                className="text-xs font-semibold text-purple-600 dark:text-purple-400 hover:underline flex items-center gap-1"
                            >
                                <span className="material-symbols-outlined text-[15px]">tune</span>
                                {showPromptEditor ? 'Ẩn nội dung Prompt' : 'Xem / sửa nhanh Prompt'}
                            </button>
                            {showPromptEditor && (
                                <div className="flex items-center gap-2.5">
                                    {activeSavedPrompt && hasUnsavedDiff && (
                                        <button
                                            type="button"
                                            onClick={() => {
                                                if (onSavePrompt && customPrompt.trim()) {
                                                    onSavePrompt({
                                                        id: activeSavedPrompt.id,
                                                        name: activeSavedPrompt.name,
                                                        content: customPrompt.trim(),
                                                        applyNow: true
                                                    });
                                                }
                                            }}
                                            className="text-[11px] font-semibold text-emerald-600 dark:text-emerald-400 hover:underline whitespace-nowrap"
                                        >
                                            Cập nhật
                                        </button>
                                    )}
                                    <button
                                        type="button"
                                        onClick={() => onOpenPromptModal && onOpenPromptModal('create', null, customPrompt)}
                                        className="text-[11px] font-semibold text-primary hover:underline whitespace-nowrap"
                                    >
                                        Lưu thành mới
                                    </button>
                                    <button
                                        type="button"
                                        onClick={() => {
                                            if (onSelectPrompt) {
                                                onSelectPrompt('default');
                                            } else {
                                                setCustomPrompt(defaultPrompt);
                                                showToast('Đã khôi phục Prompt mặc định', 'info');
                                            }
                                        }}
                                        className="text-[11px] font-semibold text-text-secondary hover:text-primary whitespace-nowrap"
                                    >
                                        Mặc định
                                    </button>
                                </div>
                            )}
                        </div>
                        {showPromptEditor && (
                            <textarea
                                value={customPrompt}
                                onChange={e => setCustomPrompt(e.target.value)}
                                rows={4}
                                className="w-full px-3 py-2 bg-white dark:bg-slate-900 border border-border-light dark:border-slate-700 rounded-xl text-[11px] font-mono text-text-main dark:text-gray-200 focus:ring-2 focus:ring-purple-500/20 focus:border-purple-500 outline-none"
                                placeholder="Nhập hướng dẫn cho AI... (có thể dùng {{content}} làm vị trí nội dung gốc)"
                            />
                        )}
                    </div>

                    <div className="mt-2">
                        <button
                            type="button"
                            disabled={isTesting}
                            onClick={async () => {
                                setIsTesting(true);
                                addLog('info', `🔍 Đang kiểm tra kết nối Gemini AI (${model})...`);
                                try {
                                    const res = await fetch('/api/gemini/test', {
                                        method: 'POST',
                                        headers: { 'Content-Type': 'application/json' },
                                        body: JSON.stringify({ model })
                                    });
                                    const rawText = await res.text();
                                    let data = {};
                                    try { data = rawText ? JSON.parse(rawText) : {}; } catch (_) {}
                                    if (res.ok && data.ok) {
                                        addLog('success', `✅ Kết nối Gemini AI sẵn sàng! (${data.model} - ${data.latencyMs}ms)`);
                                        showToast(`Kết nối Gemini AI thành công (${data.latencyMs}ms)!`, 'success');
                                    } else {
                                        const fallbackErr = res.status === 504
                                            ? 'Máy chủ Vercel hết thời gian chờ (504). Hãy thử chọn Gemini 3.1 Flash Lite.'
                                            : (rawText && !rawText.trim().startsWith('<') ? rawText.trim().slice(0, 180) : `Lỗi máy chủ (HTTP ${res.status})`);
                                        throw new Error(data.error || fallbackErr);
                                    }
                                } catch (e) {
                                    addLog('error', `❌ Lỗi kết nối AI: ${e.message}`);
                                    showToast(e.message, 'error');
                                } finally {
                                    setIsTesting(false);
                                }
                            }}
                            className="w-full py-2.5 bg-gray-100 dark:bg-slate-800 hover:bg-gray-200 dark:hover:bg-slate-700 disabled:opacity-60 text-text-secondary dark:text-gray-200 text-xs font-bold rounded-xl transition-colors flex items-center justify-center gap-2 border border-border-light dark:border-slate-700"
                        >
                            <span className={`material-symbols-outlined text-[18px] ${isTesting ? 'animate-spin' : ''}`}>
                                {isTesting ? 'progress_activity' : 'api'}
                            </span>
                            {isTesting ? 'Đang kiểm tra...' : 'Kiểm tra kết nối AI'}
                        </button>
                    </div>
                </div>
            );
        }

        function shuffleItemsArray(arr) {
            const copy = Array.isArray(arr) ? [...arr] : [];
            for (let i = copy.length - 1; i > 0; i--) {
                const j = Math.floor(Math.random() * (i + 1));
                const tmp = copy[i];
                copy[i] = copy[j];
                copy[j] = tmp;
            }
            return copy;
        }

        function getEffectiveImageCount(total, countSetting) {
            if (!total || total <= 0) return 0;
            const n = Math.floor(Number(countSetting) || 0);
            if (n <= 0 || n >= total) return total;
            return n;
        }

        function buildImageConfigKey(sourceImages, countSetting, isShuffle) {
            const ids = Array.isArray(sourceImages) ? sourceImages.map(img => img.id).join(',') : '';
            const total = Array.isArray(sourceImages) ? sourceImages.length : 0;
            const take = getEffectiveImageCount(total, countSetting);
            return `${ids}|${take}|${isShuffle ? 1 : 0}`;
        }

        function selectImagesForPost(sourceImages, postIndex, countSetting, isShuffle) {
            if (!Array.isArray(sourceImages) || sourceImages.length === 0) return [];
            const total = sourceImages.length;
            const take = getEffectiveImageCount(total, countSetting);
            if (isShuffle) {
                return shuffleItemsArray(sourceImages).slice(0, take);
            }
            if (take >= total) {
                return [...sourceImages];
            }
            const start = (Math.max(0, postIndex) * take) % total;
            const picked = [];
            for (let k = 0; k < take; k++) {
                picked.push(sourceImages[(start + k) % total]);
            }
            return picked;
        }

        function formatRotationRange(total, postIndex, countSetting) {
            const take = getEffectiveImageCount(total, countSetting);
            if (take <= 0) return '';
            if (take >= total) return total === 1 ? '#1' : `#1–#${total}`;
            const start = (Math.max(0, postIndex) * take) % total;
            const indices = [];
            for (let k = 0; k < take; k++) {
                indices.push(((start + k) % total) + 1);
            }
            if (indices.length === 1) return `#${indices[0]}`;
            const isContiguous = indices.every((num, idx) => idx === 0 || num === indices[idx - 1] + 1);
            if (isContiguous) return `#${indices[0]}–#${indices[indices.length - 1]}`;
            return indices.map(n => `#${n}`).join(', ');
        }

        function isGenericFbDisplayName(name) {
            const clean = String(name || '').replace(/\uFFFD/g, '').replace(/\s+/g, ' ').trim().toLowerCase();
            if (!clean || clean.length < 2) return true;
            return new Set([
                'facebook', 'facebook user', 'bạn', 'you', 'trang cá nhân', 'profile',
                'trang cá nhân của bạn', 'your profile', 'trang chủ', 'home', 'menu',
                'tài khoản', 'account', 'thông báo', 'notifications', 'đăng nhập', 'log in',
                'tài khoản facebook', 'tài khoản cá nhân'
            ]).has(clean) || /^\d+$/.test(clean);
        }

        function cleanFbDisplayName(name) {
            if (!name || typeof name !== 'string') return '';
            const cleaned = name
                .replace(/^\(\d+[\+\d]*\)\s*/, '')
                .replace(/^(?:ảnh đại diện của|profile picture of|trang cá nhân của|profile of|menu tài khoản của|account menu for|chuyển sang|switch to)\s+/i, '')
                .replace(/\s*\(trang\)\s*$/i, '')
                .replace(/\s*[\|•-]\s*Facebook\s*$/i, '')
                .replace(/\uFFFD/g, '')
                .replace(/\s+/g, ' ')
                .trim();
            return isGenericFbDisplayName(cleaned) ? '' : cleaned;
        }

        function mergeFbPagesLists(existingList = [], incomingList = [], excludePersonal = null) {
            const byNameKey = new Map();
            const idToNameKey = new Map();
            const personalId = excludePersonal?.personalId ? String(excludePersonal.personalId).trim() : '';
            const personalNameKey = excludePersonal?.personalName ? cleanFbDisplayName(excludePersonal.personalName).toLowerCase() : '';

            const add = (p) => {
                if (!p || !p.id) return;
                const id = String(p.id).trim();
                if (!id || (personalId && id === personalId)) return;
                const name = cleanFbDisplayName(p.name);
                if (!name) return;
                const nameKey = name.toLowerCase();
                if (personalNameKey && nameKey === personalNameKey) return;

                const existingKey = idToNameKey.get(id) || (byNameKey.has(nameKey) ? nameKey : null);
                const prev = existingKey ? byNameKey.get(existingKey) : null;
                const newIsNumeric = /^\d+$/.test(id);
                const prevIsNumeric = prev ? /^\d+$/.test(String(prev.id)) : false;

                // Prefer numeric ID over slug_ ID; keep existing numeric ID if both are numeric unless incoming is explicitly preferred
                const resolvedId = prev
                    ? (newIsNumeric && !prevIsNumeric ? id : prev.id)
                    : id;
                const resolvedUrl = (p.url && !p.url.includes('profile.php?id='))
                    ? p.url
                    : (prev?.url || p.url || (/^\d+$/.test(resolvedId) ? `https://www.facebook.com/profile.php?id=${resolvedId}` : `https://www.facebook.com/${resolvedId.replace(/^slug_/, '')}`));

                const merged = {
                    id: resolvedId,
                    name,
                    image: p.image || p.picture || prev?.image || null,
                    url: resolvedUrl
                };
                if (existingKey && existingKey !== nameKey) {
                    byNameKey.delete(existingKey);
                }
                byNameKey.set(nameKey, merged);
                idToNameKey.set(id, nameKey);
                idToNameKey.set(resolvedId, nameKey);
            };
            (Array.isArray(existingList) ? existingList : []).forEach(add);
            (Array.isArray(incomingList) ? incomingList : []).forEach(add);
            return Array.from(byNameKey.values()).sort((a, b) => a.name.localeCompare(b.name, 'vi'));
        }

        function mergeFbUserPayload(prev, incoming) {
            if (!incoming || typeof incoming !== 'object') return prev || null;
            const prevPid = prev?.personalId ? String(prev.personalId).trim() : null;
            const incPid = incoming?.personalId ? String(incoming.personalId).trim() : null;
            const sameAccount = Boolean(
                prev && (
                    (prevPid && incPid)
                        ? (prevPid === incPid)
                        : (prev.userId && incoming.userId && String(prev.userId) === String(incoming.userId))
                )
            );
            const personalId = incPid || (sameAccount ? prevPid : null) || (!incoming.isPageProfile ? incoming.userId : null);
            const actingPageId = incoming.isPageProfile ? (incoming.actingPageId || incoming.userId || null) : null;
            const isPageProfile = Boolean(incoming.isPageProfile && actingPageId);

            const incomingPersonalName = cleanFbDisplayName(incoming.personalName || (!isPageProfile ? (incoming.userName || incoming.name) : ''));
            const prevPersonalName = sameAccount ? cleanFbDisplayName(prev.personalName || (!prev.isPageProfile ? (prev.userName || prev.name) : '')) : '';
            const personalName = incomingPersonalName || prevPersonalName || '';

            const incomingActingPageName = isPageProfile ? cleanFbDisplayName(incoming.actingPageName || incoming.userName || incoming.name) : '';
            const prevActingPageName = (sameAccount && prev.actingPageId && String(prev.actingPageId) === String(actingPageId))
                ? cleanFbDisplayName(prev.actingPageName || prev.userName)
                : '';
            const actingPageName = isPageProfile ? (incomingActingPageName || prevActingPageName || '') : '';

            const personalAvatar = incoming.personalAvatar || (!isPageProfile ? incoming.userAvatar : '') || (sameAccount ? (prev.personalAvatar || (!prev.isPageProfile ? prev.userAvatar : '')) : '') || '';
            const actingPageAvatar = isPageProfile
                ? (incoming.actingPageAvatar || incoming.userAvatar || (sameAccount && String(prev.actingPageId) === String(actingPageId) ? (prev.actingPageAvatar || prev.userAvatar) : '') || '')
                : '';

            const activeName = isPageProfile
                ? (actingPageName || personalName || '')
                : (personalName || '');
            const activeAvatar = (isPageProfile ? (actingPageAvatar || personalAvatar) : personalAvatar) || '';

            return {
                ...(sameAccount ? prev : {}),
                ...incoming,
                userId: isPageProfile ? actingPageId : (personalId || incoming.userId),
                personalId: personalId || null,
                personalName: personalName || null,
                personalAvatar,
                isPageProfile,
                actingPageId,
                actingPageName: actingPageName || null,
                actingPageAvatar,
                userName: activeName || 'Tài khoản Facebook',
                userAvatar: activeAvatar
            };
        }

        function resolvePersonalDisplay(fbUser) {
            if (!fbUser) return { name: 'Tài khoản cá nhân', hasRealName: false, avatar: '' };
            const realName = cleanFbDisplayName(fbUser.personalName || (!fbUser.isPageProfile ? (fbUser.userName || fbUser.name) : ''));
            const avatar = fbUser.personalAvatar || (!fbUser.isPageProfile ? fbUser.userAvatar : '') || '';
            return {
                name: realName || 'Tài khoản cá nhân',
                hasRealName: Boolean(realName),
                avatar
            };
        }

        function resolveActiveIdentity(fbUser, selectedPage) {
            if (selectedPage) {
                const pageName = cleanFbDisplayName(selectedPage.name) || 'Trang Facebook';
                return {
                    name: pageName,
                    avatar: selectedPage.image || selectedPage.picture || '',
                    isPage: true
                };
            }
            if (fbUser && fbUser.isPageProfile) {
                const pageName = cleanFbDisplayName(fbUser.actingPageName || fbUser.userName || fbUser.name);
                return {
                    name: pageName || 'Trang Facebook',
                    avatar: fbUser.actingPageAvatar || fbUser.userAvatar || '',
                    isPage: true
                };
            }
            const personal = resolvePersonalDisplay(fbUser);
            return {
                name: personal.hasRealName ? personal.name : 'Tài khoản Facebook',
                avatar: personal.avatar,
                isPage: false
            };
        }

        function App() {
            const [theme, setTheme] = useState(() => storage.get('theme', 'light'));
            const [lang, setLang] = useState(() => storage.get('lang', 'vi'));
            const t = (key) => {
                let text = translations[lang][key] || key;
                if (typeof text === 'string') {
                    return text.replace(/AutoPost Pro/g, settings.appName || 'AutoPost Pro');
                }
                return text;
            };
            const [extensionStatus, setExtensionStatus] = useState(() => storage.get('extension_status', false));
            const [settings, setSettings] = useState({
                appName: 'AutoPost Pro',
                logoUrl: '',
                bankName: 'mbbank',
                bankNo: '0886041173',
                bankUser: 'HOANG PHUONG ANH',
                qrTemplate: 'https://img.vietqr.io/image/mbbank-0886041173-compact.png'
            });
            const [fbUser, setFbUser] = useState(() => storage.get('fb_user_info', null));
            const fbUserRef = useRef(fbUser);
            useEffect(() => {
                fbUserRef.current = fbUser;
            }, [fbUser]);
            const [content, setContent] = useState(() => storage.get('fb_post_content', '') || '');
            const [groups, setGroups] = useState(() => storage.get('fb_groups', []));
            const [selectedGroups, setSelectedGroups] = useState(() => new Set(storage.get('fb_selected_groups', [])));
            const [images, setImages] = useState([]);

            // Load images from IndexedDB on mount (async)
            useEffect(() => {
                imageDB.load().then(saved => {
                    if (saved && saved.length > 0) setImages(saved);
                });
                // Also clean up any old localStorage images to free space
                try {
                    const oldKey = storage.getUserPrefix() + 'fb_post_images';
                    if (localStorage.getItem(oldKey)) {
                        localStorage.removeItem(oldKey);
                    }
                } catch(e) {}
            }, []);
            const [isPosting, setIsPosting] = useState(false);
            const [safeDelayMin, setSafeDelayMin] = useState(() => storage.get('fb_delay_min', 60));
            const [safeDelayMax, setSafeDelayMax] = useState(() => storage.get('fb_delay_max', 120));
            const [postMode, setPostMode] = useState(() => storage.get('fb_post_mode', 'desktop'));
            const [model, setModel] = useState(() => {
                const saved = storage.get('gemini_model', 'gemini-3.1-flash-lite');
                return ['gemini-4-hydrogen', 'gemini-3.1-flash-lite'].includes(saved) ? saved : 'gemini-3.1-flash-lite';
            });
            const [previewMode, setPreviewMode] = useState(() => {
                const params = new URLSearchParams(window.location.search);
                if (params.get('autostart') === '1') return true;
                return storage.get('preview_mode', false);
            });
            useEffect(() => {
                if (previewMode && !fbUser) {
                    setFbUser({
                        userName: 'Tài khoản Facebook (Xem trước)',
                        userId: 'preview_fb',
                        userAvatar: ''
                    });
                }
            }, [previewMode, fbUser]);
            const [firebaseReady, setFirebaseReady] = useState(false);
            const groupsRef = useRef(groups);
            useEffect(() => { groupsRef.current = groups; }, [groups]);
            const stopPostingRef = useRef(false);
            const typingIntervalRef = useRef(null);
            const userSettingsLoadedRef = useRef(false);
            const defaultPrompt = `Viết lại nội dung sau thành một bài đăng Facebook tự nhiên, mạch lạc, khác biệt hoàn toàn về cách diễn đạt để chống trùng lặp khi đăng nhiều nhóm và trình bày thoáng mắt trên điện thoại.

BỐ CỤC LINH HOẠT (CHỈ đưa vào những phần CÓ THẬT trong bài gốc, tách đoạn bằng 1 dòng trống):
- Giữ đúng thể loại bài gốc (nếu là bài chia sẻ / kể chuyện / tâm sự thì giữ giọng tự nhiên gần gũi; nếu là bài bán hàng thì trình bày rõ ràng, thuyết phục).
- Mở đầu thu hút tự nhiên (KHÔNG viết toàn bộ chữ IN HOA gây cảm giác spam).
- Các ý chính rõ ràng: mỗi ý dùng 1 emoji phù hợp ở đầu dòng và XUỐNG DÒNG RIÊNG.
- Nếu bài gốc có giá bán, ưu đãi, địa chỉ, giờ mở cửa hoặc SĐT/Zalo: giữ nguyên 100% thông tin thật đó.

NGUYÊN TẮC CẤM TUYỆT ĐỐI:
- TUYỆT ĐỐI KHÔNG tự bịa thêm số điện thoại, Zalo, Hotline, địa chỉ, giờ mở cửa, giá bán, khuyến mãi hay #hashtag nếu bài gốc KHÔNG CÓ.
- Không dùng ký tự markdown (**in đậm**, *in nghiêng*, \`\`\`, ###).
- Không thêm lời giải thích hay ghi chú ("Dưới đây là", "Biến thể", "Final", "Note").
- Chỉ trả về duy nhất nội dung bài viết hoàn chỉnh bằng tiếng Việt.

Input:
{{content}}`;
            const [customPrompt, setCustomPrompt] = useState(() => storage.get('ai_custom_prompt', defaultPrompt));
            const customPromptRef = useRef(customPrompt);
            useEffect(() => { customPromptRef.current = customPrompt; }, [customPrompt]);
            const [savedPrompts, setSavedPrompts] = useState(() => {
                const raw = storage.get('ai_saved_prompts', []);
                return Array.isArray(raw)
                    ? raw.filter(p => p && typeof p.id === 'string' && typeof p.name === 'string' && typeof p.content === 'string')
                    : [];
            });
            const [activePromptId, setActivePromptId] = useState(() => storage.get('ai_active_prompt_id', 'default'));
            const [promptModalState, setPromptModalState] = useState({ open: false, mode: 'create', targetId: null, draftContent: '' });
            const [writingStyle, setWritingStyle] = useState(() => storage.get('ai_writing_style', 'auto'));
            const [isGeneratingVariations, setIsGeneratingVariations] = useState(false);
            const [toasts, setToasts] = useState([]);
            const toastTimersRef = useRef(new Map());
            const [logs, setLogs] = useState([]);
            const [progress, setProgress] = useState(0);
            const [isRewriting, setIsRewriting] = useState(false);
            const [collections, setCollections] = useState(() => storage.get('favorite_group_collections', []));

            // Page Posts Feature State
            const [activeTab, setActiveTab] = useState('groups'); // 'groups' | 'page_posts'
            const [mobilePostTab, setMobilePostTab] = useState('compose'); // 'compose' | 'groups' | 'progress'
            const [mobileSettingsOpen, setMobileSettingsOpen] = useState(false);
            const [pageUrl, setPageUrl] = useState('');
            const [pagePosts, setPagePosts] = useState([]);
            const [selectedPosts, setSelectedPosts] = useState(new Set());
            const [shareCaption, setShareCaption] = useState('');
            const [isScanning, setIsScanning] = useState(false);
            const [isScanningGroups, setIsScanningGroups] = useState(false); // Track group scan
            const REQUIRED_EXT_VERSION = '4.3';
            const [installedExtVersion, setInstalledExtVersion] = useState(() => (typeof document !== 'undefined' ? (document.documentElement?.dataset?.fbToolInstalled || '') : ''));
            const [duplicateExtCount, setDuplicateExtCount] = useState(0);
            const seenExtIdsRef = useRef(new Set());
            const [isSharing, setIsSharing] = useState(false);
            const stopSharingRef = useRef(false);
            const [shareCountdown, setShareCountdown] = useState(null); // null or { current, total, nextGroupName }
            const [shareDelayMin, setShareDelayMin] = useState(() => storage.get('share_delay_min', 10));
            const [shareDelayMax, setShareDelayMax] = useState(() => storage.get('share_delay_max', 20));
            const [postingCountdown, setPostingCountdown] = useState(null); // null or { current, total }
            const [successItems, setSuccessItems] = useState(() => {
                const saved = storage.get('success_items', []);
                return Array.isArray(saved) ? saved.slice(0, 100) : [];
            });
            const successItemsRef = useRef(successItems);
            useEffect(() => {
                successItemsRef.current = successItems;
                storage.set('success_items', successItems.slice(0, 100));
            }, [successItems]);
            const [isCheckingStatus, setIsCheckingStatus] = useState(false);
            const [checkProgress, setCheckProgress] = useState(null); // { done, total }
            const stopStatusCheckRef = useRef(false);
            const pendingStatusChecksRef = useRef(new Map());
            const autoCheckQueueRef = useRef([]);
            const autoCheckRunningRef = useRef(false);

            const resolvePageFromUrl = () => {
                if (typeof window !== 'undefined') {
                    if (window.__AUTOPOST_INITIAL_PAGE__) return window.__AUTOPOST_INITIAL_PAGE__;
                    const path = (window.location.pathname || '/').toLowerCase();
                    if (path.startsWith('/share')) return 'share';
                    if (path.startsWith('/pricing') || path.startsWith('/subscription')) return 'subscription';
                }
                return 'post';
            };

            const PAGE_ROUTES = {
                post: '/',
                share: '/share',
                subscription: '/pricing'
            };

            // Main Navigation State - Multi-Page synced
            const [activePage, setActivePageState] = useState(resolvePageFromUrl); // 'post' | 'share' | 'subscription'
            const setActivePage = useCallback((nextPage) => {
                const targetUrl = PAGE_ROUTES[nextPage] || '/';
                const currentPath = (window.location.pathname || '/').replace(/\.html$/i, '') || '/';
                const normalizedCurrent = currentPath === '/index' ? '/' : currentPath;
                if (normalizedCurrent !== targetUrl && window.location.protocol !== 'file:') {
                    storage.set('active_page', nextPage);
                    window.location.href = targetUrl;
                    return;
                }
                setActivePageState(nextPage);
            }, []);
            const [fbPages, setFbPages] = useState(() => {
                const cachedUser = storage.get('fb_user_info', null);
                return mergeFbPagesLists([], storage.get('fb_pages', []), cachedUser);
            }); // User's managed Facebook Pages
            const [selectedPage, setSelectedPage] = useState(() => {
                const saved = storage.get('last_selected_page', null);
                if (!saved || !saved.id) return null;
                const cleaned = cleanFbDisplayName(saved.name);
                return cleaned ? { ...saved, name: cleaned } : null;
            });
            const [isFetchingPages, setIsFetchingPages] = useState(false);

            useEffect(() => {
                storage.set('fb_pages', fbPages);
            }, [fbPages]);

            useEffect(() => {
                if (selectedPage) {
                    storage.set('last_selected_page', selectedPage);
                } else {
                    storage.remove('last_selected_page');
                }
            }, [selectedPage]);
            const [sidebarCollapsed, setSidebarCollapsed] = useState(() => storage.get('sidebar_collapsed', false));
            // Spin Content state - Default ON
            const [spinEnabled, setSpinEnabled] = useState(true);
            // Image distribution settings: 0 = all images, N = fixed N images per post; shuffleImages independent from spinEnabled
            const [imagesPerPost, setImagesPerPost] = useState(() => {
                const saved = Number(storage.get('fb_images_per_post', 0));
                return Number.isFinite(saved) && saved >= 0 ? Math.floor(saved) : 0;
            });
            const [shuffleImages, setShuffleImages] = useState(() => {
                const saved = storage.get('fb_shuffle_images', true);
                return saved !== false;
            });

            useEffect(() => {
                storage.set('fb_images_per_post', imagesPerPost);
            }, [imagesPerPost]);

            useEffect(() => {
                storage.set('fb_shuffle_images', shuffleImages);
            }, [shuffleImages]);

            useEffect(() => {
                if (images.length > 0 && imagesPerPost > images.length) {
                    setImagesPerPost(images.length);
                }
            }, [images.length, imagesPerPost]);

            // ========================================
            // Google Auth & Subscription State
            // ========================================
            const [googleUser, setGoogleUser] = useState(() => storage.get('google_user', null));
            const [authInitialized, setAuthInitialized] = useState(() => Boolean(storage.get('preview_mode', false) || storage.get('google_user', null) || window.__AUTOPOST_INITIAL_PAGE__ === 'subscription'));
            const [subscription, setSubscription] = useState(() => storage.get('subscription', {
                plan: 'free', // 'free' | 'pro' | 'enterprise'
                expiresAt: null,
                status: 'active', // 'active' | 'expired' | 'pending'
                history: []
            }));
            const [showPaymentModal, setShowPaymentModal] = useState(false);
            const [selectedPlan, setSelectedPlan] = useState(null);
            const [userRole, setUserRole] = useState('user');
            const [timeTick, setTimeTick] = useState(0);

            useEffect(() => {
                const interval = setInterval(() => {
                    setTimeTick(prev => prev + 1);
                }, 60000);
                return () => clearInterval(interval);
            }, []);

            // Google Sign-In handler (Unified Shared Login)
            const handleGoogleLogin = useCallback(() => {
                const currentRoute = PAGE_ROUTES[activePage] || '/';
                window.location.href = `/login?redirect=${encodeURIComponent(currentRoute)}`;
            }, [activePage]);

            const handleGoogleLogout = useCallback(() => {
                const clearLocal = () => {
                    setGoogleUser(null);
                    setSubscription({
                        plan: 'free',
                        expiresAt: null,
                        status: 'active',
                        history: []
                    });
                    storage.remove('google_user');
                    storage.remove('subscription');
                    storage.remove('extension_status');
                    showToast('Đã đăng xuất Google', 'info');
                };

                if (auth) {
                    auth.signOut().then(clearLocal).then(() => {
                        window.location.reload();
                    }).catch(e => {
                        console.error('Sign out error:', e);
                        clearLocal();
                        window.location.reload();
                    });
                } else {
                    clearLocal();
                    window.location.reload();
                }
            }, []);

            // Firebase & Local Auth Bootstrap Listener
            useEffect(() => {
                let unsub = null;
                let cancelled = false;
                const safetyTimer = setTimeout(() => {
                    if (!cancelled) setAuthInitialized(true);
                }, 700);

                initFirebaseFromServer().then(({ auth: fbAuth }) => {
                    if (cancelled) return;
                    setFirebaseReady(true);

                    if (!fbAuth) {
                        clearTimeout(safetyTimer);
                        const cachedRole = storage.get('user_role', 'user');
                        if (cachedRole) setUserRole(cachedRole);
                        setAuthInitialized(true);
                        return;
                    }

                    unsub = fbAuth.onAuthStateChanged(user => {
                        clearTimeout(safetyTimer);
                        if (user) {
                            const storageUser = {
                                name: user.displayName,
                                email: user.email,
                                picture: user.photoURL,
                                sub: user.uid,
                                isFirebaseAuth: true
                            };
                            setGoogleUser(storageUser);
                            storage.set('google_user', storageUser);
                        } else {
                            const cachedUser = storage.get('google_user', null);
                            if (!cachedUser || cachedUser.isFirebaseAuth) {
                                setGoogleUser(null);
                            }
                        }
                        setAuthInitialized(true);
                    });
                });

                return () => {
                    cancelled = true;
                    clearTimeout(safetyTimer);
                    if (typeof unsub === 'function') unsub();
                };
            }, []);

            // System Settings Listener (Firebase RTDB when authenticated, else local /api/settings)
            useEffect(() => {
                const loadLocalSettings = () => {
                    fetch('/api/settings')
                        .then(r => r.ok ? r.json() : null)
                        .then(val => {
                            if (val) {
                                setSettings({
                                    appName: val.appName || 'AutoPost Pro',
                                    logoUrl: val.logoUrl || '',
                                    bankName: val.bankName || 'mbbank',
                                    bankNo: val.bankNo || '',
                                    bankUser: val.bankUser || '',
                                    qrTemplate: val.qrTemplate || ''
                                });
                            }
                        })
                        .catch(() => {});
                };

                if (rtdb && auth && auth.currentUser) {
                    const settingsRef = rtdb.ref('settings');
                    const onSettings = settingsRef.on('value', snapshot => {
                        const val = snapshot.val();
                        if (val) {
                            setSettings({
                                appName: val.appName || 'AutoPost Pro',
                                logoUrl: val.logoUrl || '',
                                bankName: val.bankName || 'mbbank',
                                bankNo: val.bankNo || '',
                                bankUser: val.bankUser || '',
                                qrTemplate: val.qrTemplate || ''
                            });
                        }
                    }, () => {
                        loadLocalSettings();
                    });
                    return () => {
                        settingsRef.off('value', onSettings);
                    };
                }

                loadLocalSettings();
            }, [firebaseReady, googleUser]);

            // Dynamic Document Title Updater
            useEffect(() => {
                const appLabel = settings.appName || 'AutoPost Pro';
                if (activePage === 'share') {
                    document.title = `Chia sẻ bài viết - ${appLabel}`;
                } else if (activePage === 'subscription') {
                    document.title = `Gói dịch vụ - ${appLabel}`;
                } else {
                    document.title = `${appLabel} - Đăng bài tự động lên nhiều nhóm Facebook`;
                }
            }, [settings.appName, activePage]);

            // Realtime database or local server subscription sync listener
            useEffect(() => {
                if (!googleUser || !googleUser.sub) return;

                if (rtdb && auth && auth.currentUser && googleUser.isFirebaseAuth) {
                    const subRef = rtdb.ref('users/' + googleUser.sub + '/subscription');
                    const onValue = subRef.on('value', (snapshot) => {
                        const subData = snapshot.val();
                        if (subData) {
                            setSubscription(subData);
                            storage.set('subscription', subData);
                        }
                    }, (error) => {
                        console.warn('RTDB Subscription listener fallback:', error.message);
                    });

                    return () => {
                        subRef.off('value', onValue);
                    };
                }

                fetch(`/api/users/${encodeURIComponent(googleUser.sub)}`)
                    .then(r => r.ok ? r.json() : null)
                    .then(userData => {
                        if (userData && userData.subscription) {
                            setSubscription(userData.subscription);
                            storage.set('subscription', userData.subscription);
                        }
                        if (userData && userData.role) {
                            setUserRole(userData.role);
                        }
                    })
                    .catch(() => {});
            }, [googleUser, firebaseReady]);

            // Realtime database user role sync listener
            useEffect(() => {
                if (!googleUser || !googleUser.sub) {
                    setUserRole('user');
                    return;
                }
                const adminEmails = ['hungboa5075@gmail.com', 'admin@autopost.local'];
                const adminUids = ['112937746933560753066', '113264177727144211176'];
                const isBootstrappedAdmin =
                    (googleUser.email && adminEmails.includes(googleUser.email.toLowerCase())) ||
                    adminUids.includes(googleUser.sub);

                if (isBootstrappedAdmin) {
                    setUserRole('admin');
                }
                if (!rtdb || !auth || !auth.currentUser || !googleUser.isFirebaseAuth) {
                    if (!isBootstrappedAdmin) {
                        const cachedRole = storage.get('user_role', 'admin');
                        setUserRole(cachedRole || 'user');
                    }
                    return;
                }
                const roleRef = rtdb.ref('users/' + googleUser.sub + '/role');
                const onRole = roleRef.on('value', snapshot => {
                    const role = snapshot.val() || (isBootstrappedAdmin ? 'admin' : 'user');
                    setUserRole(isBootstrappedAdmin ? 'admin' : role);
                }, (error) => {
                    console.warn('RTDB Role listener fallback:', error.message);
                });
                return () => {
                    roleRef.off('value', onRole);
                };
            }, [googleUser, firebaseReady]);

            // Effective subscription: Admin accounts are always Pro permanently (no renewal needed)
            const effectiveSubscription = useMemo(() => {
                if (userRole === 'admin') {
                    return {
                        ...(subscription || { history: [] }),
                        plan: 'pro',
                        status: 'active',
                        expiresAt: null,
                        isLifetime: true,
                        pendingPlan: null,
                        pendingMonths: null,
                        history: Array.isArray(subscription?.history) ? subscription.history : []
                    };
                }
                return subscription;
            }, [userRole, subscription]);

            // Ensure admin RTDB subscription stays Pro lifetime if synced
            useEffect(() => {
                if (userRole !== 'admin' || !googleUser || !googleUser.sub) return;
                const needsSync =
                    subscription?.plan !== 'pro' ||
                    subscription?.status !== 'active' ||
                    subscription?.expiresAt !== null ||
                    !subscription?.isLifetime;
                if (!needsSync) return;

                const permanentAdminSub = {
                    ...(subscription || { history: [] }),
                    plan: 'pro',
                    status: 'active',
                    expiresAt: null,
                    isLifetime: true,
                    pendingPlan: null,
                    pendingMonths: null,
                    history: Array.isArray(subscription?.history) ? subscription.history : []
                };
                setSubscription(permanentAdminSub);
                storage.set('subscription', permanentAdminSub);

                if (rtdb && auth && auth.currentUser && googleUser.isFirebaseAuth) {
                    rtdb.ref('users/' + googleUser.sub + '/subscription').set(permanentAdminSub).catch(() => {});
                }
            }, [userRole, googleUser, firebaseReady]);

            // Subscription helpers
            const getSubscriptionDaysLeft = useCallback(() => {
                if (userRole === 'admin') return 999999;
                if (!effectiveSubscription.expiresAt) return 0;
                const now = new Date();
                const exp = new Date(effectiveSubscription.expiresAt);
                const diff = Math.ceil((exp - now) / (1000 * 60 * 60 * 24));
                return Math.max(0, diff);
            }, [userRole, effectiveSubscription.expiresAt]);

            const getSubscriptionTimeLeft = useCallback(() => {
                if (userRole === 'admin') {
                    return { days: Infinity, hours: 0, text: 'Vĩnh viễn (Admin)', isLifetime: true };
                }
                if (!effectiveSubscription.expiresAt || effectiveSubscription.status === 'expired') return { days: 0, hours: 0, text: 'Hết hạn' };
                const exp = new Date(effectiveSubscription.expiresAt);
                const diffMs = exp - new Date();
                if (diffMs <= 0) return { days: 0, hours: 0, text: 'Hết hạn' };
                
                const totalHours = Math.floor(diffMs / (1000 * 60 * 60));
                const days = Math.floor(totalHours / 24);
                const hours = totalHours % 24;
                
                let text = '';
                if (days > 0) {
                    text += `${days} ngày `;
                }
                text += `${hours} giờ`;
                return { days, hours, text };
            }, [userRole, effectiveSubscription.expiresAt, effectiveSubscription.status]);

            const isSubscriptionActive = useCallback(() => {
                if (userRole === 'admin') return true;
                if (effectiveSubscription.plan === 'free') return true;
                if (effectiveSubscription.status === 'expired') return false;
                const daysLeft = getSubscriptionDaysLeft();
                return daysLeft > 0;
            }, [userRole, effectiveSubscription.plan, effectiveSubscription.status, getSubscriptionDaysLeft]);

            const handleSelectPlan = useCallback((plan) => {
                if (!googleUser) {
                    showToast(t('sub_require_login'), 'error');
                    return;
                }
                if (userRole === 'admin') {
                    showToast('Tài khoản Admin luôn mặc định gói Pro vĩnh viễn, không cần gia hạn.', 'info');
                    return;
                }
                if (plan === 'free') {
                    const updated = { ...subscription, plan: 'free', expiresAt: null, status: 'active', pendingPlan: null, pendingMonths: null };
                    setSubscription(updated);
                    storage.set('subscription', updated);

                    if (googleUser && googleUser.sub && rtdb && auth && auth.currentUser && googleUser.isFirebaseAuth) {
                        rtdb.ref('users/' + googleUser.sub + '/subscription').set(updated)
                            .catch(e => console.error('RTDB Update Error:', e));
                    } else if (googleUser && googleUser.sub) {
                        fetch('/api/users/sync', {
                            method: 'POST',
                            headers: { 'Content-Type': 'application/json' },
                            body: JSON.stringify({ ...googleUser, id: googleUser.sub, subscription: updated })
                        }).catch(() => {});
                    }

                    showToast('Đã chuyển sang gói Miễn phí', 'info');
                    return;
                }
                if (plan === 'enterprise') {
                    setSelectedPlan('enterprise');
                    setShowPaymentModal(true);
                    return;
                }
                setSelectedPlan(plan);
                setShowPaymentModal(true);
            }, [googleUser, userRole, subscription, t]);

            const handleConfirmPayment = useCallback((months = 1) => {
                const now = new Date();
                const safeMonths = Math.max(1, parseInt(months, 10) || 1);

                const historyEntry = {
                    id: Date.now(),
                    plan: selectedPlan,
                    months: safeMonths,
                    date: now.toISOString(),
                    status: 'pending',
                    amount: selectedPlan === 'pro' ? safeMonths * 199000 : safeMonths * 499000
                };

                const updatedSubscription = {
                    ...subscription,
                    status: 'pending',
                    pendingPlan: selectedPlan,
                    pendingMonths: safeMonths,
                    history: [historyEntry, ...(subscription.history || [])]
                };

                setSubscription(updatedSubscription);
                storage.set('subscription', updatedSubscription);

                // Update RTDB (when Firebase authenticated) or built-in local server API
                if (auth && auth.currentUser && rtdb && googleUser && googleUser.sub && googleUser.isFirebaseAuth) {
                    rtdb.ref('users/' + googleUser.sub + '/subscription').set(updatedSubscription)
                        .then(() => {
                            showToast('Đã ghi nhận thanh toán! Đang chờ xác nhận.', 'success');
                        }).catch(e => {
                            console.error('RTDB Update Error:', e);
                            showToast('Đã ghi nhận (Offline). Lỗi đồng bộ hệ thống!', 'warning');
                        });
                } else if (googleUser && googleUser.sub) {
                    fetch('/api/users/sync', {
                        method: 'POST',
                        headers: { 'Content-Type': 'application/json' },
                        body: JSON.stringify({
                            id: googleUser.sub,
                            name: googleUser.name,
                            email: googleUser.email,
                            picture: googleUser.picture,
                            subscription: updatedSubscription
                        })
                    }).then(() => {
                        showToast('Đã ghi nhận thanh toán! Đang chờ Admin xác nhận.', 'success');
                    }).catch(() => {
                        showToast('Đã ghi nhận thanh toán! Đang chờ xác nhận.', 'success');
                    });
                } else {
                    showToast('Đã ghi nhận thanh toán! Đang chờ xác nhận.', 'success');
                }

                setShowPaymentModal(false);
            }, [selectedPlan, subscription, googleUser]);

            // Auto-check subscription expiry (Admin accounts never expire)
            useEffect(() => {
                if (userRole === 'admin') return;
                if (subscription.expiresAt && subscription.plan !== 'free') {
                    const daysLeft = getSubscriptionDaysLeft();
                    if (daysLeft <= 0 && subscription.status !== 'expired') {
                        setSubscription(prev => {
                            const updated = { ...prev, status: 'expired' };
                            storage.set('subscription', updated);
                            return updated;
                        });
                    }
                    if (daysLeft > 0 && daysLeft <= 3) {
                        showToast(`Gói ${subscription.plan.toUpperCase()} sắp hết hạn! Còn ${daysLeft} ngày.`, 'warning');
                    }
                }
            }, [userRole]);

            useEffect(() => { storage.set('subscription', subscription); }, [subscription]);

            useEffect(() => {
                document.documentElement.classList.toggle('dark', theme === 'dark');
                storage.set('theme', theme);
            }, [theme]);
            useEffect(() => { storage.set('lang', lang); }, [lang]);
            useEffect(() => { storage.set('preview_mode', previewMode); }, [previewMode]);

            // Sync Gemini Model to Local Storage and Firebase RTDB (only after initial load)
            useEffect(() => {
                storage.set('gemini_model', model);
                if (!googleUser || !googleUser.sub || !googleUser.isFirebaseAuth || !rtdb || !auth?.currentUser || !userSettingsLoadedRef.current) return;

                const timer = setTimeout(() => {
                    rtdb.ref('users/' + googleUser.sub + '/gemini_model').set(model)
                        .catch(e => {
                            console.warn('RTDB gemini_model set warning:', e.message);
                        });
                }, 1000);
                return () => clearTimeout(timer);
            }, [model, googleUser]);

            // Sync Favorite Group Collections to Local Storage and Firebase RTDB (only after initial load)
            useEffect(() => {
                storage.set('favorite_group_collections', collections);
                if (!googleUser || !googleUser.sub || !googleUser.isFirebaseAuth || !rtdb || !auth?.currentUser || !userSettingsLoadedRef.current) return;

                rtdb.ref('users/' + googleUser.sub + '/favorite_group_collections').set(collections)
                    .catch(e => {
                        console.warn('RTDB collections set warning:', e.message);
                    });
            }, [collections, googleUser]);

            // Sync Saved AI Prompts to Local Storage and Firebase RTDB (only after initial load)
            useEffect(() => {
                storage.set('ai_saved_prompts', savedPrompts);
                if (!googleUser || !googleUser.sub || !googleUser.isFirebaseAuth || !rtdb || !auth?.currentUser || !userSettingsLoadedRef.current) return;

                rtdb.ref('users/' + googleUser.sub + '/ai_saved_prompts').set(savedPrompts)
                    .catch(e => {
                        console.warn('RTDB ai_saved_prompts set warning:', e.message);
                    });
            }, [savedPrompts, googleUser]);

            useEffect(() => {
                storage.set('ai_active_prompt_id', activePromptId);
                if (!googleUser || !googleUser.sub || !googleUser.isFirebaseAuth || !rtdb || !auth?.currentUser || !userSettingsLoadedRef.current) return;

                rtdb.ref('users/' + googleUser.sub + '/ai_active_prompt_id').set(activePromptId)
                    .catch(e => {
                        console.warn('RTDB ai_active_prompt_id set warning:', e.message);
                    });
            }, [activePromptId, googleUser]);

            // Load user settings (collections, gemini_model, saved prompts) from RTDB on login/mount BEFORE allowing writes
            useEffect(() => {
                userSettingsLoadedRef.current = false;
                if (!googleUser || !googleUser.sub || !googleUser.isFirebaseAuth || !rtdb || !auth?.currentUser) {
                    userSettingsLoadedRef.current = true;
                    return;
                }

                let active = true;

                const modelRef = rtdb.ref('users/' + googleUser.sub + '/gemini_model');
                const collectionsRef = rtdb.ref('users/' + googleUser.sub + '/favorite_group_collections');
                const promptsRef = rtdb.ref('users/' + googleUser.sub + '/ai_saved_prompts');
                const activePromptRef = rtdb.ref('users/' + googleUser.sub + '/ai_active_prompt_id');

                Promise.all([
                    modelRef.once('value').catch(() => null),
                    collectionsRef.once('value').catch(() => null),
                    promptsRef.once('value').catch(() => null),
                    activePromptRef.once('value').catch(() => null)
                ]).then(([modelSnap, colSnap, promptsSnap, activePromptSnap]) => {
                    if (!active) return;

                    if (modelSnap && modelSnap.val() !== null) {
                        const val = modelSnap.val();
                        const validModel = ['gemini-4-hydrogen', 'gemini-3.1-flash-lite'].includes(val) ? val : 'gemini-4-hydrogen';
                        setModel(validModel);
                        storage.set('gemini_model', validModel);
                    }

                    if (colSnap && colSnap.val() !== null) {
                        const val = colSnap.val();
                        setCollections(Array.isArray(val) ? val : []);
                        storage.set('favorite_group_collections', Array.isArray(val) ? val : []);
                    }

                    let loadedPrompts = null;
                    if (promptsSnap && promptsSnap.val() !== null) {
                        const val = promptsSnap.val();
                        loadedPrompts = Array.isArray(val)
                            ? val.filter(p => p && typeof p.id === 'string' && typeof p.name === 'string' && typeof p.content === 'string')
                            : [];
                        setSavedPrompts(loadedPrompts);
                        storage.set('ai_saved_prompts', loadedPrompts);
                    }

                    if (activePromptSnap && activePromptSnap.val() !== null) {
                        const remoteActiveId = String(activePromptSnap.val() || 'default');
                        const listToSearch = loadedPrompts || savedPrompts;
                        const matched = listToSearch.find(p => p.id === remoteActiveId);
                        if (matched) {
                            setActivePromptId(matched.id);
                            setCustomPrompt(matched.content);
                            storage.set('ai_active_prompt_id', matched.id);
                            storage.set('ai_custom_prompt', matched.content);
                        } else if (remoteActiveId === 'default') {
                            setActivePromptId('default');
                            storage.set('ai_active_prompt_id', 'default');
                        }
                    }

                    userSettingsLoadedRef.current = true;
                });

                return () => {
                    active = false;
                };
            }, [googleUser, firebaseReady]);

            useEffect(() => { storage.set('active_page', activePage); }, [activePage]);
            useEffect(() => { storage.set('fb_groups', groups); }, [groups]);
            useEffect(() => { storage.set('fb_selected_groups', [...selectedGroups]); }, [selectedGroups]);
            useEffect(() => { storage.set('ai_custom_prompt', customPrompt); }, [customPrompt]);
            useEffect(() => { storage.set('ai_writing_style', writingStyle); }, [writingStyle]);
            useEffect(() => { storage.set('fb_post_content', content); }, [content]);
            useEffect(() => { imageDB.save(images); }, [images]);

            useEffect(() => {
                // Auto-upgrade ONLY known legacy default prompts (never overwrite user's saved custom prompts)
                const saved = storage.get('ai_custom_prompt', '');
                const savedActiveId = storage.get('ai_active_prompt_id', 'default');
                const isKnownLegacyDefault =
                    saved &&
                    (saved.includes('QUY TẮC HARDCORE') ||
                        saved.includes('BẮT BUỘC TRÌNH BÀY THEO 5 PHẦN TÁCH BIỆT BẰNG DÒNG TRỐNG') ||
                        saved.includes('CẤU TRÚC CHUẨN 5 KHỐI'));
                if (isKnownLegacyDefault && savedActiveId === 'default') {
                    storage.set('ai_custom_prompt', defaultPrompt);
                    setCustomPrompt(defaultPrompt);
                }

                // Migrate legacy/deprecated model selections to fast Gemini 3.1 Flash Lite
                const savedModel = storage.get('gemini_model', '');
                if (!savedModel || !['gemini-4-hydrogen', 'gemini-3.1-flash-lite'].includes(savedModel)) {
                    storage.set('gemini_model', 'gemini-3.1-flash-lite');
                    setModel('gemini-3.1-flash-lite');
                }
            }, []);

            const removeToast = useCallback((id) => {
                const existingTimer = toastTimersRef.current.get(id);
                if (existingTimer) {
                    clearTimeout(existingTimer);
                    toastTimersRef.current.delete(id);
                }
                setToasts(prev => prev.filter(t => t.id !== id));
            }, []);

            const showToast = useCallback((message, type = 'info', duration = 3000) => {
                const id = `${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
                setToasts(prev => {
                    const next = [...prev, { id, message, type, duration }];
                    if (next.length > 4) {
                        const evicted = next.slice(0, next.length - 4);
                        evicted.forEach(t => {
                            const oldTimer = toastTimersRef.current.get(t.id);
                            if (oldTimer) {
                                clearTimeout(oldTimer);
                                toastTimersRef.current.delete(t.id);
                            }
                        });
                        return next.slice(-4);
                    }
                    return next;
                });
                const timer = setTimeout(() => {
                    toastTimersRef.current.delete(id);
                    setToasts(prev => prev.filter(t => t.id !== id));
                }, duration);
                toastTimersRef.current.set(id, timer);
            }, []);

            useEffect(() => {
                return () => {
                    toastTimersRef.current.forEach(timer => clearTimeout(timer));
                    toastTimersRef.current.clear();
                };
            }, []);
            const normalizeFbUrl = (url) => {
                if (!url || typeof url !== 'string') return url;
                return url.trim().replace(/\\\//g, '/').replace(/([^:]\/)\/+/g, '$1');
            };
            const runSingleStatusCheck = (item) => new Promise((resolve) => {
                if (!item || !item.link) return resolve({ status: 'unknown' });
                setSuccessItems(prev => prev.map(it => it.id === item.id ? {
                    ...it,
                    status: 'checking',
                    statusDetail: 'Đang tự động kiểm tra trên Facebook...'
                } : it));
                const timer = setTimeout(() => {
                    if (pendingStatusChecksRef.current.has(item.id)) {
                        pendingStatusChecksRef.current.delete(item.id);
                        setSuccessItems(prev => prev.map(it => it.id === item.id ? {
                            ...it,
                            status: 'unknown',
                            statusDetail: 'Hết thời gian chờ phản hồi từ Facebook (hãy bấm kiểm tra lại)',
                            checkedAt: new Date().toLocaleTimeString('vi-VN')
                        } : it));
                        resolve({ status: 'unknown' });
                    }
                }, 25000);
                pendingStatusChecksRef.current.set(item.id, (res) => {
                    clearTimeout(timer);
                    resolve(res);
                });
                window.postMessage({
                    type: 'CHECK_POST_STATUS',
                    requestId: item.id,
                    url: item.link,
                    groupId: item.groupId || ''
                }, '*');
            });

            const enqueueAutoCheck = (item) => {
                if (!item || !item.link) return;
                const liveVer = (typeof document !== 'undefined' && document.documentElement?.dataset?.fbToolInstalled) || '';
                if (!liveVer || liveVer !== REQUIRED_EXT_VERSION) return;
                autoCheckQueueRef.current.push(item);
                if (autoCheckRunningRef.current) return;
                autoCheckRunningRef.current = true;
                (async () => {
                    try {
                        while (autoCheckQueueRef.current.length > 0) {
                            const next = autoCheckQueueRef.current.shift();
                            const elapsed = Date.now() - (next.createdAt || 0);
                            if (elapsed < 2500) {
                                await new Promise(r => setTimeout(r, 2500 - elapsed));
                            }
                            const res = await runSingleStatusCheck(next);
                            const icon = res.status === 'live' ? '🟢' : res.status === 'pending' ? '🟡' : res.status === 'removed' ? '🔴' : '⚪';
                            const label = res.status === 'live' ? 'Đang hiển thị (Đã duyệt)' : res.status === 'pending' ? 'Chờ QTV duyệt' : res.status === 'removed' ? 'Bị gỡ / Từ chối' : 'Chưa xác định';
                            addLog('info', `${icon} Tự động kiểm tra "${next.groupName}": ${label}`);
                            if (autoCheckQueueRef.current.length > 0) {
                                await new Promise(r => setTimeout(r, 500));
                            }
                        }
                    } finally {
                        autoCheckRunningRef.current = false;
                    }
                })();
            };

            const recordSuccessItem = ({ groupId, groupName, link, action = 'post', isPending = false }) => {
                const cleanLink = link ? normalizeFbUrl(link) : '';
                const pendingFlag = Boolean(isPending || (cleanLink && cleanLink.includes('/my_pending_content')));
                const liveVer = (typeof document !== 'undefined' && document.documentElement?.dataset?.fbToolInstalled) || '';
                const willAutoCheck = Boolean(cleanLink && liveVer === REQUIRED_EXT_VERSION);
                const item = {
                    id: `${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
                    groupId: String(groupId || ''),
                    groupName: String(groupName || groupId || '').replace(/\uFFFD/g, '').trim() || String(groupId || ''),
                    link: cleanLink,
                    action,
                    time: new Date().toLocaleTimeString('vi-VN'),
                    createdAt: Date.now(),
                    status: willAutoCheck ? 'checking' : (pendingFlag ? 'pending' : 'unchecked'),
                    statusDetail: willAutoCheck
                        ? 'Đang tự động kiểm tra trạng thái trên Facebook...'
                        : (pendingFlag ? 'Facebook báo đang chờ QTV phê duyệt' : ''),
                    checkedAt: null
                };
                setSuccessItems(prev => [item, ...prev].slice(0, 100));
                if (willAutoCheck) {
                    enqueueAutoCheck(item);
                }
                return item;
            };
            const addLog = (type, message, link = null) => {
                const time = new Date().toLocaleTimeString('vi-VN');
                const cleanLink = link ? normalizeFbUrl(link) : link;
                setLogs(prev => {
                    const lastLog = prev[prev.length - 1];
                    // Collapse consecutive countdown logs into one line
                    const isCountdown = typeof message === 'string' && message.includes('s trước nhóm');
                    const wasCountdown = lastLog && typeof lastLog.message === 'string' && lastLog.message.includes('s trước nhóm');

                    if (lastLog && isCountdown && wasCountdown) {
                        const newLogs = [...prev];
                        newLogs[newLogs.length - 1] = { time, type, message, link: cleanLink };
                        return newLogs;
                    }
                    return [...prev, { time, type, message, link: cleanLink }];
                });
            };

            // Pending posts tracker for Promise-based waiting (normalized string keys)
            const pendingPostsRef = React.useRef(new Map());

            const abortAllPendingPosts = (reason = 'Stopped') => {
                pendingPostsRef.current.forEach(({ resolve }) => {
                    resolve({ success: false, aborted: true, error: reason });
                });
                pendingPostsRef.current.clear();
            };

            const waitForPostResult = (groupId, timeoutMs = 60000) => {
                const key = String(groupId);
                return new Promise((resolve, reject) => {
                    const timeoutId = setTimeout(() => {
                        if (pendingPostsRef.current.has(key)) {
                            pendingPostsRef.current.delete(key);
                            reject(new Error('Timeout waiting for post result'));
                        }
                    }, timeoutMs);

                    pendingPostsRef.current.set(key, {
                        resolve: (val) => { clearTimeout(timeoutId); resolve(val); },
                        reject: (err) => { clearTimeout(timeoutId); reject(err); }
                    });
                });
            };

            // Extension Messaging
            useEffect(() => {
                let pollIntervalId;
                let watchdogIntervalId;
                let lastSeenTime = storage.get('extension_status', false) ? Date.now() : 0;
                let hasCheckedLogin = false;

                const markExtensionActive = (verFromMsg, extIdFromMsg, fromMessage = false) => {
                    lastSeenTime = Date.now();
                    setExtensionStatus(true);
                    storage.set('extension_status', true);
                    const detectedVer = String(verFromMsg || document.documentElement?.dataset?.fbToolInstalled || '').trim();
                    if (detectedVer) {
                        setInstalledExtVersion(detectedVer);
                        try { if (document.documentElement) document.documentElement.dataset.fbToolInstalled = detectedVer; } catch (_) {}
                    }
                    if (fromMessage) {
                        if (extIdFromMsg) {
                            const idKey = `id:${extIdFromMsg}`;
                            if (!seenExtIdsRef.current.has(idKey)) {
                                seenExtIdsRef.current.add(idKey);
                            }
                            // Remove any legacy version-only placeholder if a real extId arrived for the same version
                            seenExtIdsRef.current.delete(`ver:${detectedVer}`);
                            setDuplicateExtCount(seenExtIdsRef.current.size);
                        } else if (detectedVer) {
                            const hasAnyRealId = Array.from(seenExtIdsRef.current).some((k) => k.startsWith('id:'));
                            if (!hasAnyRealId) {
                                const verKey = `ver:${detectedVer}`;
                                if (!seenExtIdsRef.current.has(verKey)) {
                                    seenExtIdsRef.current.add(verKey);
                                    setDuplicateExtCount(seenExtIdsRef.current.size);
                                }
                            } else {
                                // An older extension without extId responded alongside a v3.2 extension with extId!
                                const oldKey = `legacy:${detectedVer}`;
                                if (!seenExtIdsRef.current.has(oldKey)) {
                                    seenExtIdsRef.current.add(oldKey);
                                    setDuplicateExtCount(seenExtIdsRef.current.size);
                                }
                            }
                        }
                    }
                    if (!hasCheckedLogin) {
                        hasCheckedLogin = true;
                        window.postMessage({ type: 'CHECK_FACEBOOK_LOGIN' }, '*');
                    }
                };

                const handleMessage = (event) => {
                    if (event.source !== window || !event.data || typeof event.data !== 'object') return;
                    const { type, data } = event.data;
                    if (type === 'FB_TOOL_INSTALLED') {
                        markExtensionActive(event.data.version, event.data.extId, true);
                    }
                    if (type === 'FB_USER_INFO' || type === 'FB_LOGGED_IN') {
                        if (window.__fbClearTimer) {
                            clearTimeout(window.__fbClearTimer);
                            window.__fbClearTimer = null;
                        }
                        if (data) {
                            const prevUser = fbUserRef.current || storage.get('fb_user_info', null);
                            const mergedUser = mergeFbUserPayload(prevUser, data);
                            const prevPersonalId = prevUser?.personalId
                                ? String(prevUser.personalId)
                                : (!prevUser?.isPageProfile && prevUser?.userId ? String(prevUser.userId) : null);
                            const nextPersonalId = mergedUser?.personalId
                                ? String(mergedUser.personalId)
                                : (!mergedUser?.isPageProfile && mergedUser?.userId ? String(mergedUser.userId) : null);
                            const isAccountSwitched = Boolean(
                                prevPersonalId && nextPersonalId && prevPersonalId !== nextPersonalId
                            );
                            const prevActiveId = prevUser?.userId ? String(prevUser.userId) : null;
                            const nextActiveId = mergedUser?.userId ? String(mergedUser.userId) : null;

                            fbUserRef.current = mergedUser;
                            storage.set('fb_user_info', mergedUser);
                            setFbUser(mergedUser);

                            if (type === 'FB_USER_INFO' && (!prevUser || isAccountSwitched || prevActiveId !== nextActiveId)) {
                                const toastName = cleanFbDisplayName(
                                    mergedUser.isPageProfile
                                        ? (mergedUser.actingPageName || mergedUser.personalName || mergedUser.userName)
                                        : (mergedUser.personalName || mergedUser.userName)
                                ) || 'Facebook';
                                showToast(
                                    isAccountSwitched ? `Đã chuyển tài khoản: ${toastName}` : `Đã kết nối: ${toastName}`,
                                    'success'
                                );
                            }

                            // Build Pages discovered by extension for the current account
                            const discoveredPages = Array.isArray(data.managedPages) ? [...data.managedPages] : [];
                            if (mergedUser.isPageProfile && mergedUser.actingPageId) {
                                const actingName = cleanFbDisplayName(mergedUser.actingPageName || mergedUser.userName || data.name);
                                if (actingName) {
                                    discoveredPages.unshift({
                                        id: String(mergedUser.actingPageId),
                                        name: actingName,
                                        image: mergedUser.actingPageAvatar || mergedUser.userAvatar || null,
                                        url: `https://www.facebook.com/profile.php?id=${mergedUser.actingPageId}`
                                    });
                                }
                            }

                            if (isAccountSwitched) {
                                // Personal Facebook account changed: wipe previous account's cached Pages & selected Page
                                const freshPages = mergeFbPagesLists([], discoveredPages, mergedUser);
                                setFbPages(freshPages);
                                storage.set('fb_pages', freshPages);

                                if (mergedUser.isPageProfile && mergedUser.actingPageId) {
                                    const actingName = cleanFbDisplayName(mergedUser.actingPageName || mergedUser.userName || data.name);
                                    const actingObj = actingName ? {
                                        id: String(mergedUser.actingPageId),
                                        name: actingName,
                                        image: mergedUser.actingPageAvatar || mergedUser.userAvatar || null,
                                        url: `https://www.facebook.com/profile.php?id=${mergedUser.actingPageId}`
                                    } : null;
                                    setSelectedPage(actingObj);
                                } else {
                                    setSelectedPage(null);
                                    storage.remove('last_selected_page');
                                }

                                // Auto-refresh managed Pages for the newly switched account (once per account switch)
                                if (nextPersonalId && window.__lastAutoFetchedPagesFor !== nextPersonalId) {
                                    window.__lastAutoFetchedPagesFor = nextPersonalId;
                                    setTimeout(() => {
                                        window.postMessage({ type: 'FETCH_USER_PAGES' }, '*');
                                    }, 350);
                                }
                            } else {
                                if (discoveredPages.length > 0) {
                                    setFbPages(prev => mergeFbPagesLists(prev, discoveredPages, mergedUser));
                                }
                                if (mergedUser.isPageProfile && mergedUser.actingPageId) {
                                    const actingName = cleanFbDisplayName(mergedUser.actingPageName || mergedUser.userName || data.name);
                                    if (actingName) {
                                        const actingObj = {
                                            id: String(mergedUser.actingPageId),
                                            name: actingName,
                                            image: mergedUser.actingPageAvatar || mergedUser.userAvatar || null,
                                            url: `https://www.facebook.com/profile.php?id=${mergedUser.actingPageId}`
                                        };
                                        setSelectedPage(prev => (prev && (String(prev.id) === actingObj.id || cleanFbDisplayName(prev.name).toLowerCase() === actingName.toLowerCase())) ? { ...prev, ...actingObj } : actingObj);
                                    }
                                } else if (prevUser?.isPageProfile && !mergedUser.isPageProfile) {
                                    // User switched from Page back to Personal profile on Facebook
                                    setSelectedPage(null);
                                }
                            }
                        }
                    }
                    if (type === 'FB_NOT_LOGGED_IN') {
                        const handleClear = () => {
                            fbUserRef.current = null;
                            setFbUser(null);
                            setFbPages([]);
                            setSelectedPage(null);
                            storage.remove('fb_user_info');
                            storage.remove('fb_pages');
                            storage.remove('last_selected_page');
                            if (window.__loginRequested) {
                                window.__loginRequested = false;
                                showToast('Chưa kết nối Facebook. Đang mở cửa sổ đăng nhập...', 'warning');
                                window.postMessage({ type: 'OPEN_FACEBOOK' }, '*');
                            }
                        };

                        const cachedFb = storage.get('fb_user_info', null);
                        if (cachedFb && !window.__loginRequested) {
                            if (!window.__fbClearTimer) {
                                window.__fbClearTimer = setTimeout(() => {
                                    handleClear();
                                    window.__fbClearTimer = null;
                                }, 1500);
                            }
                        } else {
                            if (window.__fbClearTimer) {
                                clearTimeout(window.__fbClearTimer);
                                window.__fbClearTimer = null;
                            }
                            handleClear();
                        }
                    }
                    if (type === 'GROUP_DATA') {
                        // Extension sends array of groups
                        const groupsArray = Array.isArray(data) ? data : [data];
                        setGroups(prev => {
                            const existingIds = new Set(prev.map(g => g.id));
                            const newGroups = groupsArray
                                .filter(g => g && g.id && g.name && !existingIds.has(g.id))
                                .map(g => ({ ...g, name: String(g.name).replace(/\uFFFD/g, '').trim() }));
                            return [...prev, ...newGroups];
                        });
                    }
                    if (type === 'STATUS_UPDATE') {
                        const rawMsg = event.data.message !== undefined ? event.data.message : event.data.data;
                        const msg = typeof rawMsg === 'string'
                            ? rawMsg
                            : (rawMsg && typeof rawMsg === 'object'
                                ? String(rawMsg.message || rawMsg.text || '')
                                : (rawMsg == null ? '' : String(rawMsg)));
                        if (msg && msg.trim()) {
                            addLog('info', msg.trim());
                        }
                    }
                    if (type === 'ERROR') {
                        const rawErr = event.data.message !== undefined ? event.data.message : event.data.data;
                        const errMsg = typeof rawErr === 'string'
                            ? rawErr
                            : (rawErr && typeof rawErr === 'object'
                                ? String(rawErr.message || rawErr.text || 'Đã xảy ra lỗi')
                                : (rawErr == null ? 'Đã xảy ra lỗi' : String(rawErr)));
                        showToast(errMsg, 'error');
                        addLog('error', errMsg);
                        setIsScanningGroups(false);
                        setIsScanning(false);
                        setIsFetchingPages(false);
                    }
                    if (type === 'COMPLETE') {
                        showToast('Quét nhóm thành công!', 'success');
                        addLog('success', 'Quét nhóm thành công');
                        setIsScanningGroups(false);
                    }
                    if (type === 'TOTAL_COUNT') {
                        // Suppress log
                    }
                    if (type === 'POST_SUCCESS' && data) {
                        const { groupId, postId, postLink: rawPostLink, isPending } = data;
                        const postLink = rawPostLink ? normalizeFbUrl(rawPostLink) : null;
                        const normKey = String(groupId);
                        showToast(isPending ? 'Đã gửi bài (chờ QTV duyệt)!' : 'Đăng thành công!', 'success');

                        // Look up group name from live groupsRef and strip stray broken surrogate chars
                        const groupObj = groupsRef.current.find(g => String(g.id) === normKey);
                        const rawName = groupObj ? groupObj.name : normKey;
                        const groupName = String(rawName || normKey).replace(/\uFFFD/g, '').trim() || normKey;

                        if (postLink && !postLink.includes('/my_pending_content')) {
                            addLog('success', `✅ Đăng bài OK: ${groupName}`, postLink);
                            addLog('info', `🔗 Link: ${postLink}`);
                            recordSuccessItem({ groupId: normKey, groupName, link: postLink, action: 'post', isPending: !!isPending });
                        } else if (isPending || (postLink && postLink.includes('/my_pending_content'))) {
                            const pendingUrl = postLink || `https://www.facebook.com/groups/${normKey}/my_pending_content`;
                            addLog('success', `✅ Đăng bài OK: ${groupName} (chờ QTV duyệt)`, pendingUrl);
                            recordSuccessItem({ groupId: normKey, groupName, link: pendingUrl, action: 'post', isPending: true });
                        } else {
                            const fallbackUrl = `https://www.facebook.com/groups/${normKey}/my_posted_content`;
                            addLog('success', `✅ Đăng bài OK: ${groupName} (không lấy được link trực tiếp)`, fallbackUrl);
                            recordSuccessItem({ groupId: normKey, groupName, link: fallbackUrl, action: 'post', isPending: false });
                        }

                        if (pendingPostsRef.current.has(normKey)) {
                            const { resolve } = pendingPostsRef.current.get(normKey);
                            pendingPostsRef.current.delete(normKey);
                            resolve({ success: true, postLink: postLink || null, postId, isPending: !!isPending });
                        }
                    }
                    if (type === 'POST_ERROR' && data) {
                        const { groupId, message } = data;
                        const normKey = String(groupId);
                        showToast(`Lỗi đăng bài: ${message}`, 'error');
                        addLog('error', `❌ Lỗi đăng nhóm ${normKey}: ${message}`);

                        if (pendingPostsRef.current.has(normKey)) {
                            const { resolve } = pendingPostsRef.current.get(normKey);
                            pendingPostsRef.current.delete(normKey);
                            resolve({ success: false, error: message });
                        }
                    }
                    // Anti-block handlers (abort active posting loop immediately)
                    if (type === 'RATE_LIMIT_REACHED' && data) {
                        const { message, postsThisHour } = data;
                        stopPostingRef.current = true;
                        abortAllPendingPosts('Rate limit reached');
                        setIsPosting(false);
                        showToast(message, 'error');
                        addLog('error', `Rate limit: Đã đăng ${postsThisHour} bài trong giờ này`);
                    }
                    if (type === 'CHECKPOINT_DETECTED' && data) {
                        const { groupId } = data;
                        stopPostingRef.current = true;
                        abortAllPendingPosts('Checkpoint detected');
                        setIsPosting(false);
                        showToast('⚠️ Facebook yêu cầu xác minh! Dừng đăng bài.', 'error');
                        addLog('error', `Checkpoint detected tại nhóm ${groupId}. Cần xác minh tài khoản!`);
                    }
                    // Page Posts Feature Handlers
                    if (type === 'PAGE_POSTS_DATA') {
                        const postsArray = Array.isArray(data) ? data : [data];
                        setPagePosts(prev => {
                            const existingIds = new Set(prev.map(p => p.id));
                            const existingUrls = new Set(prev.map(p => p.url));
                            const newPosts = postsArray.filter(p => p && p.id && !existingIds.has(p.id) && (!p.url || !existingUrls.has(p.url)));
                            return [...prev, ...newPosts];
                        });
                    }
                    if (type === 'PAGE_POSTS_COMPLETE') {
                        setIsScanning(false);
                        const totalCount = data && typeof data.count === 'number' ? data.count : null;
                        if (totalCount === 0) {
                            showToast('Không quét được bài viết nào. Bạn có thể dán trực tiếp link bài viết ở Bước 2!', 'warning');
                            addLog('info', '⚠️ Quét xong nhưng chưa thấy bài viết công khai — có thể dán link bài viết trực tiếp ở Bước 2.');
                        } else {
                            showToast(totalCount ? `Quét thành công ${totalCount} bài viết!` : 'Quét bài viết thành công!', 'success');
                            addLog('success', totalCount ? `✅ Quét thành công ${totalCount} bài viết từ Page` : '✅ Quét bài viết thành công');
                        }
                    }
                    if (type === 'SHARE_SUCCESS' && data) {
                        const { groupId, groupName: payloadGroupName, sharedLink, postUrl, isPending } = data;
                        const normKey = String(groupId || '');
                        const groupObj = groupsRef.current.find(g => String(g.id) === normKey);
                        const resolvedName = String(payloadGroupName || groupObj?.name || normKey).replace(/\uFFFD/g, '').trim() || normKey;
                        const rawTargetLink = sharedLink || postUrl || (normKey ? `https://www.facebook.com/groups/${normKey}/my_posted_content` : '');
                        const targetLink = rawTargetLink ? normalizeFbUrl(rawTargetLink) : '';
                        const pendingFlag = Boolean(isPending || (targetLink && targetLink.includes('/my_pending_content')));
                        const pendingSuffix = pendingFlag ? ' (chờ QTV duyệt)' : '';
                        showToast(`Đã chia sẻ lên: ${resolvedName}${pendingSuffix}`, 'success');
                        addLog('success', `✅ Chia sẻ OK: ${resolvedName}${pendingSuffix}`, targetLink);
                        recordSuccessItem({ groupId: normKey, groupName: resolvedName, link: targetLink, action: 'share', isPending: pendingFlag });
                    }
                    if (type === 'POST_STATUS_RESULT' && data) {
                        const { requestId, status, detail, resolvedUrl } = data;
                        const normResolved = resolvedUrl ? normalizeFbUrl(resolvedUrl) : null;
                        const checkedTime = new Date().toLocaleTimeString('vi-VN');
                        setSuccessItems(prev => prev.map(item => {
                            if (item.id !== requestId) return item;
                            return {
                                ...item,
                                status: status || 'unknown',
                                statusDetail: detail || '',
                                link: normResolved || item.link,
                                checkedAt: checkedTime
                            };
                        }));
                        if (pendingStatusChecksRef.current.has(requestId)) {
                            const resolver = pendingStatusChecksRef.current.get(requestId);
                            pendingStatusChecksRef.current.delete(requestId);
                            resolver({ status: status || 'unknown', detail: detail || '' });
                        }
                    }
                    if (type === 'SHARE_ERROR' && data) {
                        const { groupId, groupName: payloadGroupName, message } = data;
                        const normKey = String(groupId || '');
                        const groupObj = groupsRef.current.find(g => String(g.id) === normKey);
                        const resolvedName = String(payloadGroupName || groupObj?.name || normKey).replace(/\uFFFD/g, '').trim() || normKey;
                        showToast(`Lỗi chia sẻ (${resolvedName}): ${message}`, 'error');
                        addLog('error', `❌ Lỗi chia sẻ nhóm ${resolvedName}: ${message}`);
                    }
                    // Fetch Pages Handler
                    if (type === 'FB_PAGES_DATA') {
                        const latestUser = storage.get('fb_user_info', null);
                        const cleanedPages = mergeFbPagesLists([], data || [], latestUser);
                        setFbPages(cleanedPages);
                        setSelectedPage(prev => {
                            if (!prev) return null;
                            const prevNameKey = cleanFbDisplayName(prev.name).toLowerCase();
                            const updated = cleanedPages.find(p => String(p.id) === String(prev.id) || (prevNameKey && p.name.toLowerCase() === prevNameKey));
                            return updated || prev;
                        });
                        setIsFetchingPages(false);
                        if (cleanedPages.length > 0) {
                            showToast(`Tìm thấy ${cleanedPages.length} Trang/Page!`, 'success');
                        } else {
                            showToast('Không tìm thấy Trang/Page nào! Bạn có thể dán link Page trực tiếp.', 'warning');
                        }
                    }
                    if (type === 'CURRENT_PAGE_INFO') {
                        const page = data;
                        setIsFetchingPages(false);
                        if (page && page.url) {
                            const normalizedPage = {
                                ...page,
                                name: cleanFbDisplayName(page.name) || page.name || 'Trang Facebook'
                            };
                            setSelectedPage(normalizedPage);
                            setPageUrl(normalizedPage.url);
                            storage.set('last_selected_page', normalizedPage);

                            setFbPages(prev => mergeFbPagesLists(prev, [normalizedPage]));

                            addLog('success', `✅ Đã lấy thông tin Page: ${normalizedPage.name}`);
                            // Auto scan posts after getting page
                            setPagePosts([]);
                            setSelectedPosts(new Set());
                            setIsScanning(true);
                            addLog('info', `Đang quét bài viết từ: ${page.url}`);
                            window.postMessage({ type: 'SCAN_PAGE_POSTS', pageUrl: page.url }, '*');
                        }
                    }
                };
                window.addEventListener('message', handleMessage);

                // Load cached user info from localStorage
                const cachedUser = storage.get('fb_user_info');
                if (cachedUser) {
                    setFbUser(cachedUser);
                }

                // Check DOM marker immediately (avoids postMessage race before React mounts)
                if (document.documentElement?.dataset?.fbToolInstalled) {
                    markExtensionActive();
                }

                // Check for extension and request login status immediately and via interval
                window.postMessage({ type: 'CHECK_EXTENSION' }, '*');
                pollIntervalId = setInterval(() => {
                    if (document.documentElement?.dataset?.fbToolInstalled) {
                        markExtensionActive();
                    }
                    window.postMessage({ type: 'CHECK_EXTENSION' }, '*');
                }, 2000);

                // Re-sync Facebook personal account & active profile whenever user returns to this tab or periodically while visible
                let lastFbSyncAt = 0;
                const triggerFacebookIdentitySync = (force = false) => {
                    if (!document.documentElement?.dataset?.fbToolInstalled && !storage.get('extension_status', false)) return;
                    const now = Date.now();
                    if (!force && now - lastFbSyncAt < 2000) return;
                    lastFbSyncAt = now;
                    window.postMessage({ type: 'CHECK_FACEBOOK_LOGIN' }, '*');
                };
                const handleWindowFocus = () => triggerFacebookIdentitySync(false);
                const handleVisibilityChange = () => {
                    if (!document.hidden) triggerFacebookIdentitySync(false);
                };
                window.addEventListener('focus', handleWindowFocus);
                document.addEventListener('visibilitychange', handleVisibilityChange);
                const fbSyncIntervalId = setInterval(() => {
                    if (!document.hidden) triggerFacebookIdentitySync(false);
                }, 12000);

                // Watchdog to check if extension is disabled or uninstalled
                watchdogIntervalId = setInterval(() => {
                    if (document.documentElement?.dataset?.fbToolInstalled) {
                        lastSeenTime = Date.now();
                        return;
                    }
                    if (storage.get('extension_status', false) && Date.now() - lastSeenTime > 5000) {
                        setExtensionStatus(false);
                        storage.set('extension_status', false);
                        hasCheckedLogin = false; // Reset to allow verification upon reconnect
                    }
                }, 3000);

                return () => {
                    window.removeEventListener('message', handleMessage);
                    window.removeEventListener('focus', handleWindowFocus);
                    document.removeEventListener('visibilitychange', handleVisibilityChange);
                    if (pollIntervalId) clearInterval(pollIntervalId);
                    if (fbSyncIntervalId) clearInterval(fbSyncIntervalId);
                    if (watchdogIntervalId) clearInterval(watchdogIntervalId);
                };
            }, []);

            const handleLoadDemoGroups = () => {
                const sampleGroups = [
                    { id: '101001', name: 'Cộng đồng Kinh Doanh Online Việt Nam', url: 'https://www.facebook.com/groups/101001' },
                    { id: '101002', name: 'Hội Bán Hàng Thời Trang & Phụ Kiện', url: 'https://www.facebook.com/groups/101002' },
                    { id: '101003', name: 'Chợ Tốt Hà Nội - Mua Bán Nhanh', url: 'https://www.facebook.com/groups/101003' },
                    { id: '101004', name: 'Hội Săn Deal & Khuyến Mãi Toàn Quốc', url: 'https://www.facebook.com/groups/101004' },
                    { id: '101005', name: 'Marketing & Digital Ads Thực Chiến', url: 'https://www.facebook.com/groups/101005' }
                ];
                setGroups(sampleGroups);
                setSelectedGroups(new Set(['101001', '101002']));
                showToast('Đã tải 5 nhóm Facebook mẫu (Chế độ xem trước)!', 'success');
                addLog('success', '✅ Đã tải 5 nhóm mẫu để kiểm thử giao diện & AI viết lại');
            };

            const handleScan = () => {
                if (!extensionStatus) {
                    if (previewMode) {
                        handleLoadDemoGroups();
                        return;
                    }
                    return showToast('Vui lòng cài đặt Extension trước!', 'error');
                }
                if (!fbUser) {
                    window.__loginRequested = true;
                    window.postMessage({ type: 'CHECK_FACEBOOK_LOGIN' }, '*');
                    showToast('Đang kết nối Facebook...', 'info');
                    return;
                }
                setGroups([]);
                setSelectedGroups(new Set());
                storage.remove('fb_groups');
                storage.remove('fb_selected_groups');
                setIsScanningGroups(true);
                window.postMessage({
                    type: 'START_EXTRACTION',
                    pageId: selectedPage?.id || null,
                    pageName: selectedPage?.name || null
                }, '*');
            };

            const handleStopScan = () => {
                setIsScanningGroups(false);
                window.postMessage({ type: 'STOP_EXTRACTION' }, '*');
                showToast('Đã dừng quét nhóm', 'info');
            };

            // Fetch User's Facebook Pages
            const handleFetchPages = () => {
                if (!extensionStatus) {
                    if (previewMode) {
                        const demoPages = [
                            { id: 'page_demo_1', name: 'AutoPost Official Store', url: 'https://www.facebook.com/autopostpro' },
                            { id: 'page_demo_2', name: 'Góc Review Công Nghệ & Sale', url: 'https://www.facebook.com/reviewcongnghe' }
                        ];
                        setFbPages(demoPages);
                        setSelectedPage(demoPages[0]);
                        setPageUrl(demoPages[0].url);
                        showToast('Đã tải 2 Fanpage mẫu (Chế độ xem trước)!', 'success');
                        return;
                    }
                    return showToast('Vui lòng cài đặt Extension trước!', 'error');
                }
                if (!fbUser) {
                    window.__loginRequested = true;
                    window.postMessage({ type: 'CHECK_FACEBOOK_LOGIN' }, '*');
                    showToast('Đang kết nối Facebook...', 'info');
                    return;
                }
                setIsFetchingPages(true);
                addLog('info', 'Đang cập nhật tên tài khoản & danh sách Pages...');
                window.postMessage({ type: 'CHECK_FACEBOOK_LOGIN' }, '*');
                window.postMessage({ type: 'FETCH_USER_PAGES' }, '*');
            };

            // Get currently open Facebook Page tab
            const handleGetCurrentPage = () => {
                if (!extensionStatus) {
                    if (previewMode) {
                        const demoPage = { id: 'page_demo_1', name: 'AutoPost Official Store', url: 'https://www.facebook.com/autopostpro' };
                        setSelectedPage(demoPage);
                        setPageUrl(demoPage.url);
                        setFbPages(prev => prev.some(p => p.id === demoPage.id) ? prev : [demoPage, ...prev]);
                        showToast('Đã lấy Fanpage mẫu (Chế độ xem trước)!', 'success');
                        return;
                    }
                    return showToast('Vui lòng cài đặt Extension v4.3 trước!', 'error');
                }
                setIsFetchingPages(true);
                addLog('info', 'Đang tìm tab Fanpage Facebook đang mở...');
                window.postMessage({ type: 'GET_CURRENT_PAGE' }, '*');
            };

            const handleStopCheckStatus = () => {
                stopStatusCheckRef.current = true;
                pendingStatusChecksRef.current.forEach((resolve) => resolve({ status: 'unknown', detail: 'Đã dừng kiểm tra' }));
                pendingStatusChecksRef.current.clear();
                setIsCheckingStatus(false);
                setCheckProgress(null);
            };

            const handleClearSuccessItems = () => {
                setSuccessItems([]);
                storage.set('success_items', []);
                showToast('Đã xóa danh sách bài thành công đã lưu.', 'info');
            };

            const handleSaveLiveGroupsCollection = ({ name = '', mergeCollectionId = '' } = {}) => {
                const liveItems = (successItemsRef.current || []).filter((it) => it && it.status === 'live');
                if (liveItems.length === 0) {
                    showToast('Chưa có nhóm nào đăng thành công & hiển thị ngay (không cần duyệt). Hãy chạy "Kiểm tra duyệt / gỡ" trước!', 'warning');
                    return { ok: false, count: 0 };
                }

                const extractGroupIdFromLink = (link) => {
                    if (!link) return '';
                    const m = String(link).match(/facebook\.com\/groups\/([^/?#]+)/i);
                    return m ? m[1] : '';
                };

                const resolvedIds = [];
                const seenIds = new Set();
                for (const item of liveItems) {
                    const rawId = String(item.groupId || '').trim();
                    const linkId = extractGroupIdFromLink(item.link);
                    const itemNameLower = String(item.groupName || '').trim().toLowerCase();

                    const matchedGroup = groups.find((g) => {
                        const gid = String(g.id || '').trim();
                        if (rawId && gid === rawId) return true;
                        if (linkId && gid === linkId) return true;
                        if (linkId && g.url && String(g.url).includes(`/groups/${linkId}`)) return true;
                        if (itemNameLower && String(g.name || '').trim().toLowerCase() === itemNameLower) return true;
                        return false;
                    });

                    const finalId = matchedGroup ? matchedGroup.id : (rawId || linkId);
                    const key = String(finalId || '').trim();
                    if (key && !seenIds.has(key)) {
                        seenIds.add(key);
                        resolvedIds.push(finalId);
                    }
                }

                if (resolvedIds.length === 0) {
                    showToast('Không tìm thấy ID nhóm hợp lệ từ danh sách bài hiển thị!', 'error');
                    return { ok: false, count: 0 };
                }

                if (mergeCollectionId) {
                    const targetCol = collections.find((col) => col.id === mergeCollectionId);
                    if (!targetCol) {
                        showToast('Không tìm thấy bộ sưu tập cần gộp!', 'error');
                        return { ok: false, count: 0 };
                    }
                    const existingKeys = new Set((targetCol.groupIds || []).map((id) => String(id)));
                    const merged = [...(targetCol.groupIds || [])];
                    let addedCount = 0;
                    for (const gid of resolvedIds) {
                        if (!existingKeys.has(String(gid))) {
                            existingKeys.add(String(gid));
                            merged.push(gid);
                            addedCount++;
                        }
                    }
                    const totalCount = merged.length;
                    setCollections((prev) => prev.map((col) => (
                        col.id === mergeCollectionId ? { ...col, groupIds: merged } : col
                    )));
                    if (addedCount > 0) {
                        showToast(`⭐ Đã thêm ${addedCount} nhóm không cần duyệt vào "${targetCol.name}" (tổng ${totalCount} nhóm)!`, 'success');
                    } else {
                        showToast(`Tất cả ${resolvedIds.length} nhóm không cần duyệt đã có sẵn trong "${targetCol.name}".`, 'info');
                    }
                    return { ok: true, count: resolvedIds.length, addedCount };
                }

                const now = new Date();
                const dateTag = `${String(now.getDate()).padStart(2, '0')}/${String(now.getMonth() + 1).padStart(2, '0')}`;
                const finalName = String(name || '').trim() || `Nhóm không duyệt (${dateTag})`;
                const newCol = {
                    id: Date.now() + '_' + Math.random().toString(36).substring(2, 9),
                    name: finalName,
                    groupIds: resolvedIds
                };
                setCollections((prev) => [...prev, newCol]);
                showToast(`⭐ Đã lưu bộ sưu tập "${finalName}" (${resolvedIds.length} nhóm không cần duyệt)!`, 'success');
                return { ok: true, count: resolvedIds.length };
            };

            const handleCheckPostStatuses = async (targetIds = null) => {
                const itemsToCheck = (Array.isArray(targetIds) && targetIds.length > 0)
                    ? successItemsRef.current.filter(it => targetIds.includes(it.id) && it.link)
                    : successItemsRef.current.filter(it => it.link);

                if (itemsToCheck.length === 0) {
                    return showToast('Chưa có bài viết nào có link để kiểm tra!', 'info');
                }

                if (!extensionStatus) {
                    return showToast(`Vui lòng cài đặt Extension v${REQUIRED_EXT_VERSION} để kiểm tra trạng thái duyệt / gỡ thực tế trên Facebook!`, 'error');
                }
                const liveExtVer = installedExtVersion || (typeof document !== 'undefined' ? (document.documentElement?.dataset?.fbToolInstalled || '') : '');
                if (liveExtVer && liveExtVer !== REQUIRED_EXT_VERSION) {
                    return showToast(`Cần cập nhật Extension lên v${REQUIRED_EXT_VERSION} để dùng tính năng kiểm tra bài chưa duyệt / bị gỡ!`, 'error');
                }

                if (isCheckingStatus) return;
                setIsCheckingStatus(true);
                stopStatusCheckRef.current = false;
                setCheckProgress({ done: 0, total: itemsToCheck.length });
                addLog('info', `🔍 Bắt đầu kiểm tra trạng thái ${itemsToCheck.length} bài viết trên Facebook...`);

                let liveCount = 0;
                let pendingCount = 0;
                let removedCount = 0;

                for (let idx = 0; idx < itemsToCheck.length; idx++) {
                    if (stopStatusCheckRef.current) break;
                    const item = itemsToCheck[idx];

                    setSuccessItems(prev => prev.map(it => it.id === item.id ? { ...it, status: 'checking', statusDetail: 'Đang kiểm tra trên Facebook...' } : it));

                    const result = await new Promise((resolve) => {
                        const timer = setTimeout(() => {
                            if (pendingStatusChecksRef.current.has(item.id)) {
                                pendingStatusChecksRef.current.delete(item.id);
                                setSuccessItems(prev => prev.map(it => it.id === item.id ? {
                                    ...it,
                                    status: 'unknown',
                                    statusDetail: 'Hết thời gian chờ phản hồi từ Facebook (hãy thử kiểm tra lại)',
                                    checkedAt: new Date().toLocaleTimeString('vi-VN')
                                } : it));
                                resolve({ status: 'unknown' });
                            }
                        }, 25000);

                        pendingStatusChecksRef.current.set(item.id, (res) => {
                            clearTimeout(timer);
                            resolve(res);
                        });

                        window.postMessage({
                            type: 'CHECK_POST_STATUS',
                            requestId: item.id,
                            url: item.link,
                            groupId: item.groupId || ''
                        }, '*');
                    });

                    if (result.status === 'live') liveCount++;
                    else if (result.status === 'pending') pendingCount++;
                    else if (result.status === 'removed') removedCount++;

                    setCheckProgress({ done: idx + 1, total: itemsToCheck.length });

                    if (idx < itemsToCheck.length - 1 && !stopStatusCheckRef.current) {
                        await new Promise(r => setTimeout(r, 600));
                    }
                }

                setIsCheckingStatus(false);
                setCheckProgress(null);

                if (!stopStatusCheckRef.current) {
                    const summary = `Kiểm tra xong: ${liveCount} đang hiển thị, ${pendingCount} chờ QTV duyệt, ${removedCount} bị gỡ/từ chối.`;
                    addLog('info', `📊 ${summary}`);
                    showToast(summary, removedCount > 0 ? 'warning' : 'success');
                }
            };

            // Add a direct Facebook post/reel/video link manually into Step 2
            const handleAddManualPostUrl = (rawUrl) => {
                let cleanUrl = String(rawUrl || '').trim();
                if (!cleanUrl) {
                    showToast('Vui lòng dán link bài viết Facebook!', 'error');
                    return false;
                }
                if (!/^https?:\/\//i.test(cleanUrl)) {
                    cleanUrl = 'https://' + cleanUrl;
                }
                const isFbLink = /(facebook\.com|fb\.watch|fb\.com)/i.test(cleanUrl);
                if (!isFbLink) {
                    showToast('Link phải là bài viết/video/reel từ Facebook!', 'error');
                    return false;
                }
                const normalized = cleanUrl.split('#')[0];
                const postId = 'manual_' + Date.now() + '_' + Math.random().toString(36).slice(2, 6);
                const shortLabel = normalized
                    .replace(/^https?:\/\/(www\.|m\.)?facebook\.com\//i, '')
                    .slice(0, 72);
                const newPost = {
                    id: postId,
                    url: normalized,
                    text: `Bài viết dán trực tiếp (${shortLabel || normalized})`,
                    time: 'Link trực tiếp',
                    type: /\/(videos|reel|watch)/i.test(normalized) ? 'video' : 'text',
                    media: null
                };
                setPagePosts(prev => {
                    const existing = prev.find(p => p.url === normalized);
                    if (existing) {
                        setSelectedPosts(sel => new Set([...sel, existing.id]));
                        return prev;
                    }
                    return [newPost, ...prev];
                });
                setSelectedPosts(prev => new Set([...prev, postId]));
                showToast('Đã thêm link bài viết vào danh sách chia sẻ!', 'success');
                addLog('success', `✅ Đã thêm bài viết trực tiếp: ${normalized}`);
                return true;
            };

            const handleStopShare = () => {
                stopSharingRef.current = true;
                showToast('Đang dừng chiến dịch chia sẻ...', 'info');
                addLog('info', '⏹ Người dùng yêu cầu dừng chia sẻ.');
            };

            // Page Posts Feature Handlers
            const handleScanPagePosts = () => {
                const trimmedUrl = pageUrl.trim();
                if (!trimmedUrl) return showToast('Vui lòng nhập URL Fanpage hoặc link bài viết Facebook!', 'error');
                if (!extensionStatus) {
                    if (previewMode) {
                        const demoPosts = [
                            {
                                id: 'post_demo_1',
                                url: 'https://www.facebook.com/autopostpro/posts/10001',
                                text: '🔥 Khai trương ưu đãi giảm 40% toàn bộ sản phẩm trong tuần này! Nhắn tin ngay để nhận mã freeship.',
                                time: '2 giờ trước',
                                type: 'text'
                            },
                            {
                                id: 'post_demo_2',
                                url: 'https://www.facebook.com/autopostpro/posts/10002',
                                text: '✨ Bộ sưu tập mới đã lên kệ — giao hàng toàn quốc 24h, kiểm tra hàng trước khi thanh toán.',
                                time: 'Hôm qua',
                                type: 'text'
                            }
                        ];
                        setPagePosts(demoPosts);
                        setSelectedPosts(new Set(['post_demo_1']));
                        showToast('Đã tải 2 bài viết mẫu (Chế độ xem trước)!', 'success');
                        addLog('success', '✅ Đã quét 2 bài viết mẫu từ trang');
                        return;
                    }
                    return showToast('Vui lòng cài đặt Extension v4.3 trước!', 'error');
                }

                setPagePosts([]);
                setSelectedPosts(new Set());
                setIsScanning(true);
                addLog('info', `Đang quét bài viết từ: ${trimmedUrl}`);
                window.postMessage({ type: 'SCAN_PAGE_POSTS', pageUrl: trimmedUrl }, '*');
            };

            const handleSharePosts = async () => {
                if (!extensionStatus && !previewMode) return showToast('Vui lòng cài đặt Extension v4.3 trước!', 'error');
                const liveExtVer = installedExtVersion || (typeof document !== 'undefined' ? (document.documentElement?.dataset?.fbToolInstalled || '') : '');
                if (extensionStatus && liveExtVer && liveExtVer !== REQUIRED_EXT_VERSION) {
                    const msg = `Chrome đang chạy Extension bản cũ (v${liveExtVer})! Vui lòng vào chrome://extensions gỡ bản cũ và cài bản v${REQUIRED_EXT_VERSION} để chia sẻ đúng nhóm đã chọn.`;
                    addLog('error', `⚠️ ${msg}`);
                    return showToast(msg, 'error');
                }
                if (extensionStatus && duplicateExtCount > 1) {
                    const msg = `Phát hiện ${duplicateExtCount} bản Extension đang cùng bật trong Chrome! Hãy vào chrome://extensions gỡ toàn bộ bản cũ, chỉ giữ lại duy nhất v${REQUIRED_EXT_VERSION}.`;
                    addLog('error', `⚠️ ${msg}`);
                    return showToast(msg, 'error');
                }
                if (selectedPosts.size === 0) return showToast('Vui lòng chọn ít nhất 1 bài viết!', 'error');
                if (selectedGroups.size === 0) return showToast('Vui lòng chọn ít nhất 1 nhóm!', 'error');

                // Subscription Check (Admin accounts are permanently Pro)
                if (userRole !== 'admin') {
                    if (effectiveSubscription.plan === 'free' && selectedGroups.size > 3) {
                        return showToast('Gói MIỄN PHÍ chỉ được chọn tối đa 3 nhóm. Vui lòng nâng cấp!', 'error');
                    }
                    if (effectiveSubscription.plan !== 'free' && !isSubscriptionActive()) {
                        return showToast('Gói dịch vụ đã hết hạn. Vui lòng gia hạn để tiếp tục!', 'error');
                    }
                }

                stopSharingRef.current = false;
                setIsSharing(true);
                setShareCountdown(null);
                setProgress(0);
                const postsToShare = pagePosts.filter(p => selectedPosts.has(p.id));
                const groupsToShare = groups.filter(g => selectedGroups.has(g.id));
                const total = postsToShare.length * groupsToShare.length;
                const minSec = Math.max(3, Number(shareDelayMin) || 10);
                const maxSec = Math.max(minSec, Number(shareDelayMax) || 20);
                storage.set('share_delay_min', minSec);
                storage.set('share_delay_max', maxSec);

                addLog('info', `🚀 Bắt đầu chia sẻ ${postsToShare.length} bài viết lên ${groupsToShare.length} nhóm${!extensionStatus ? ' (Mô phỏng)' : ''}`);

                let count = 0;
                let successCount = 0;
                outerLoop: for (const post of postsToShare) {
                    for (const group of groupsToShare) {
                        if (stopSharingRef.current) {
                            addLog('info', '⏹ Đã dừng chia sẻ theo yêu cầu.');
                            break outerLoop;
                        }

                        // Live countdown between shares (interruptible)
                        if (count > 0) {
                            const delaySec = !extensionStatus ? 3 : (Math.floor(Math.random() * (maxSec - minSec + 1)) + minSec);
                            for (let s = delaySec; s > 0; s--) {
                                if (stopSharingRef.current) {
                                    setShareCountdown(null);
                                    addLog('info', '⏹ Đã dừng chia sẻ theo yêu cầu.');
                                    break outerLoop;
                                }
                                setShareCountdown({ current: s, total: delaySec, nextGroupName: group.name });
                                addLog('info', `⏳ Đếm ngược ${s}s trước nhóm tiếp theo: ${group.name}...`);
                                await new Promise(r => setTimeout(r, 1000));
                            }
                            setShareCountdown(null);
                        }

                        // Validate URL before sharing
                        let shareUrl = post.url || post.id;
                        if (!shareUrl || shareUrl === '' ||
                            shareUrl.endsWith('/photo/') ||
                            shareUrl.endsWith('/photo') ||
                            !/(facebook\.com|fb\.watch|fb\.com)/i.test(shareUrl)) {
                            addLog('error', `❌ URL bài viết không hợp lệ: ${shareUrl}`);
                            count++;
                            setProgress(Math.round((count / total) * 100));
                            continue;
                        }

                        if (stopSharingRef.current) {
                            addLog('info', '⏹ Đã dừng chia sẻ theo yêu cầu.');
                            break outerLoop;
                        }

                        addLog('info', `📤 Chia sẻ trực tiếp bài gốc → ${group.name} (${shareUrl.replace(/^https?:\/\/(www\.)?facebook\.com/i, '')})`);

                        if (!extensionStatus && previewMode) {
                            await new Promise(r => setTimeout(r, 400));
                            successCount++;
                            addLog('success', `✅ Chia sẻ OK: ${group.name}`, `https://www.facebook.com/groups/${group.id}/posts/demo_${Date.now()}/`);
                        } else {
                            window.postMessage({
                                type: 'SHARE_POST_TO_GROUP',
                                groupId: group.id,
                                groupName: group.name,
                                groupUrl: group.url || `https://www.facebook.com/groups/${group.id}`,
                                postUrl: shareUrl,
                                caption: ''
                            }, '*');

                            // Wait for share result with proper listener cleanup & stop support
                            try {
                                await new Promise((resolve) => {
                                    let settled = false;
                                    const finish = (result) => {
                                        if (settled) return;
                                        settled = true;
                                        clearTimeout(timeout);
                                        clearInterval(stopCheck);
                                        window.removeEventListener('message', handler);
                                        resolve(result);
                                    };
                                    const handler = (event) => {
                                        if (event.source !== window || !event.data || typeof event.data !== 'object') return;
                                        const { type, data } = event.data;
                                        if (type === 'SHARE_SUCCESS' && data && String(data.groupId) === String(group.id)) {
                                            successCount++;
                                            finish({ success: true });
                                        }
                                        if (type === 'SHARE_ERROR' && data && String(data.groupId) === String(group.id)) {
                                            finish({ success: false });
                                        }
                                    };
                                    const stopCheck = setInterval(() => {
                                        if (stopSharingRef.current) finish({ success: false, stopped: true });
                                    }, 500);
                                    const timeout = setTimeout(() => {
                                        addLog('error', `⏰ Quá thời gian chờ chia sẻ nhóm ${group.name}`);
                                        finish({ success: false, timeout: true });
                                    }, 120000);
                                    window.addEventListener('message', handler);
                                });
                            } catch (e) {
                                addLog('error', `⏰ Timeout chia sẻ nhóm ${group.name}`);
                            }
                        }

                        count++;
                        setProgress(Math.round((count / total) * 100));
                    }
                }

                const wasStopped = stopSharingRef.current;
                stopSharingRef.current = false;
                setShareCountdown(null);
                setIsSharing(false);
                if (wasStopped) {
                    addLog('info', `⏹ Đã dừng! Chia sẻ thành công ${successCount}/${count} lượt đã chạy.`);
                    showToast(`Đã dừng chia sẻ (${successCount}/${count} thành công)`, 'info');
                } else {
                    addLog('success', `✅ Hoàn thành! Chia sẻ thành công ${successCount}/${total} lượt`);
                    showToast(`Hoàn thành chia sẻ ${successCount}/${total} lượt!`, 'success');
                }
            };

            // Helpers (nested spintax supported with safety cap)
            const spinContent = (text) => {
                if (!text) return "";
                let result = text;
                for (let pass = 0; pass < 10; pass++) {
                    const next = result.replace(/\{([^{}]+)\}/g, (match, p1) => {
                        const options = p1.split('|');
                        return options[Math.floor(Math.random() * options.length)];
                    });
                    if (next === result) break;
                    result = next;
                }
                return result;
            };

            const shuffleArray = (array) => {
                let newArr = array.map((item, idx) => ({
                    ...item,
                    id: (item.id || idx) + '_' + Math.random().toString(36).substring(2, 7)
                }));
                for (let i = newArr.length - 1; i > 0; i--) {
                    const j = Math.floor(Math.random() * (i + 1));
                    [newArr[i], newArr[j]] = [newArr[j], newArr[i]];
                }
                return newArr;
            };

            const [groupVariations, setGroupVariations] = useState({});
            const rewritingIdsRef = useRef(new Set());

            // Ordered selected group IDs matching handleStartPost traversal order
            const getOrderedSelectedGroupIds = () => {
                const ordered = groups.filter(g => selectedGroups.has(g.id)).map(g => g.id);
                selectedGroups.forEach(id => {
                    if (!ordered.includes(id)) ordered.push(id);
                });
                return ordered;
            };

            // Sync group variations when selectedGroups, groups, spinEnabled, or image distribution settings change.
            useEffect(() => {
                const orderedIds = getOrderedSelectedGroupIds();
                const currentImageKey = buildImageConfigKey(images, imagesPerPost, shuffleImages);

                setGroupVariations(prev => {
                    const next = { ...prev };
                    let changed = false;

                    Object.keys(next).forEach(groupId => {
                        if (!selectedGroups.has(groupId)) {
                            delete next[groupId];
                            changed = true;
                        }
                    });

                    orderedIds.forEach((groupId, idx) => {
                        if (!next[groupId]) {
                            const groupName = groups.find(g => g.id === groupId)?.name || '';
                            next[groupId] = {
                                sourceContent: content,
                                content: spinEnabled ? spinContent(content) : content,
                                images: selectImagesForPost(images, idx, imagesPerPost, shuffleImages),
                                imageConfigKey: currentImageKey,
                                postIndex: idx,
                                groupName: groupName,
                                isAiRewritten: false,
                                isRewriting: false
                            };
                            changed = true;
                        }
                    });

                    return changed ? next : prev;
                });
            }, [selectedGroups, groups, spinEnabled, images, imagesPerPost, shuffleImages]);

            // Safely update existing variations when the main editor content, images, count, or shuffle setting updates
            useEffect(() => {
                const orderedIds = getOrderedSelectedGroupIds();
                const currentImageKey = buildImageConfigKey(images, imagesPerPost, shuffleImages);

                setGroupVariations(prev => {
                    const next = { ...prev };
                    let anyChanged = false;

                    orderedIds.forEach((groupId, idx) => {
                        if (next[groupId]) {
                            const currentVar = next[groupId];
                            let nextContent = currentVar.content;
                            let nextImages = currentVar.images;
                            let nextImageKey = currentVar.imageConfigKey;
                            let nextPostIndex = currentVar.postIndex;
                            let nextIsAiRewritten = currentVar.isAiRewritten;
                            let nextIsRewriting = currentVar.isRewriting;
                            let itemChanged = false;

                            if (!spinEnabled) {
                                if (currentVar.content !== content) {
                                    nextContent = content;
                                    nextIsAiRewritten = false;
                                    nextIsRewriting = false;
                                    itemChanged = true;
                                }
                            } else {
                                if (!currentVar.content || currentVar.content.trim() === '' || !content.trim() || (!currentVar.isAiRewritten && currentVar.sourceContent !== content)) {
                                    nextContent = spinContent(content);
                                    nextIsAiRewritten = false;
                                    nextIsRewriting = false;
                                    itemChanged = true;
                                }
                            }

                            const needImageResync =
                                currentVar.imageConfigKey !== currentImageKey ||
                                (!shuffleImages && currentVar.postIndex !== idx);

                            if (needImageResync) {
                                nextImages = selectImagesForPost(images, idx, imagesPerPost, shuffleImages);
                                nextImageKey = currentImageKey;
                                nextPostIndex = idx;
                                itemChanged = true;
                            }

                            if (itemChanged) {
                                anyChanged = true;
                                next[groupId] = {
                                    ...currentVar,
                                    sourceContent: content,
                                    content: nextContent,
                                    images: nextImages,
                                    imageConfigKey: nextImageKey,
                                    postIndex: nextPostIndex,
                                    isAiRewritten: nextIsAiRewritten,
                                    isRewriting: nextIsRewriting
                                };
                            }
                        }
                    });

                    return anyChanged ? next : prev;
                });
            }, [content, images, imagesPerPost, shuffleImages, selectedGroups, groups, spinEnabled]);

            // Manually reroll random image selections across all selected groups without touching AI-generated text
            const rerollGroupImages = () => {
                if (images.length === 0) return;
                const orderedIds = getOrderedSelectedGroupIds();
                const currentImageKey = buildImageConfigKey(images, imagesPerPost, shuffleImages);
                setGroupVariations(prev => {
                    const next = { ...prev };
                    orderedIds.forEach((groupId, idx) => {
                        const groupName = groups.find(g => g.id === groupId)?.name || '';
                        next[groupId] = {
                            ...(prev[groupId] || {
                                sourceContent: content,
                                content: spinEnabled ? spinContent(content) : content,
                                groupName,
                                isAiRewritten: false,
                                isRewriting: false
                            }),
                            images: selectImagesForPost(images, idx, imagesPerPost, true),
                            imageConfigKey: currentImageKey,
                            postIndex: idx
                        };
                    });
                    return next;
                });
                showToast('Đã xáo trộn lại bộ ảnh xem trước cho các nhóm!', 'info');
            };

            // Helper: extract opening hook line from a post for anti-duplication tracking
            const extractOpeningLine = (text) => {
                if (!text || typeof text !== 'string') return '';
                const firstLine = text.split('\n').map(l => l.trim()).find(Boolean) || '';
                return firstLine.slice(0, 140);
            };

            // Generate genuinely distinct professional AI variations for each selected group
            const regenerateVariations = async () => {
                if (!content || !content.trim()) {
                    showToast('Vui lòng nhập nội dung bài viết trước khi tạo biến thể!', 'warning');
                    return;
                }
                const targetGroupIds = getOrderedSelectedGroupIds();
                if (targetGroupIds.length === 0) {
                    showToast('Vui lòng chọn ít nhất 1 nhóm để tạo biến thể AI!', 'warning');
                    return;
                }
                if (isGeneratingVariations) return;

                rewritingIdsRef.current.clear();
                const currentImageKey = buildImageConfigKey(images, imagesPerPost, shuffleImages);

                if (!spinEnabled) {
                    const next = {};
                    targetGroupIds.forEach((groupId, idx) => {
                        const groupName = groups.find(g => g.id === groupId)?.name || '';
                        next[groupId] = {
                            sourceContent: content,
                            content: formatSalesContent(content),
                            images: selectImagesForPost(images, idx, imagesPerPost, shuffleImages),
                            imageConfigKey: currentImageKey,
                            postIndex: idx,
                            groupName,
                            isAiRewritten: false,
                            isRewriting: false,
                            angleLabel: ''
                        };
                    });
                    setGroupVariations(next);
                    showToast('Đã đồng bộ bài viết gốc cho các nhóm đã chọn.', 'info');
                    return;
                }

                setIsGeneratingVariations(true);
                const maxPreviewAi = Math.min(targetGroupIds.length, 6);
                const previewGroupIds = targetGroupIds.slice(0, maxPreviewAi);

                // Initialize group images according to user's count & shuffle/rotation settings & mark previewed cards as generating
                setGroupVariations(prev => {
                    const next = { ...prev };
                    targetGroupIds.forEach((groupId, idx) => {
                        const groupName = groups.find(g => g.id === groupId)?.name || '';
                        next[groupId] = {
                            sourceContent: content,
                            content: prev[groupId]?.content || spinContent(content),
                            images: selectImagesForPost(images, idx, imagesPerPost, shuffleImages),
                            imageConfigKey: currentImageKey,
                            postIndex: idx,
                            groupName,
                            isAiRewritten: false,
                            isRewriting: idx < maxPreviewAi,
                            angleLabel: ''
                        };
                    });
                    return next;
                });

                addLog('info', `✨ Đang tạo ${previewGroupIds.length} biến thể AI chuyên nghiệp chống spam cho từng nhóm...`);
                const usedOpenings = [];
                let successCount = 0;

                try {
                    for (let i = 0; i < previewGroupIds.length; i++) {
                        const groupId = previewGroupIds[i];
                        const groupName = groups.find(g => g.id === groupId)?.name || `Nhóm #${i + 1}`;
                        try {
                            const baseSpinned = spinContent(content);
                            const aiRes = await rewriteWithGemini(baseSpinned, {
                                groupName,
                                variationIndex: i,
                                totalVariations: targetGroupIds.length,
                                writingStyle,
                                avoidOpenings: usedOpenings
                            });
                            const opening = extractOpeningLine(aiRes.text);
                            if (opening) usedOpenings.push(opening);
                            successCount++;

                            setGroupVariations(prev => ({
                                ...prev,
                                [groupId]: {
                                    ...(prev[groupId] || {}),
                                    sourceContent: content,
                                    content: aiRes.text,
                                    images: prev[groupId]?.imageConfigKey === currentImageKey
                                        ? prev[groupId].images
                                        : selectImagesForPost(images, i, imagesPerPost, shuffleImages),
                                    imageConfigKey: currentImageKey,
                                    postIndex: i,
                                    groupName,
                                    isAiRewritten: true,
                                    isRewriting: false,
                                    angleLabel: aiRes.angleLabel || `Biến thể #${i + 1}`
                                }
                            }));
                        } catch (err) {
                            setGroupVariations(prev => ({
                                ...prev,
                                [groupId]: {
                                    ...(prev[groupId] || {}),
                                    isRewriting: false
                                }
                            }));
                            addLog('error', `❌ Không tạo được biến thể AI cho "${groupName}": ${err.message}`);
                        }
                    }

                    if (successCount > 0) {
                        const extraNote = targetGroupIds.length > maxPreviewAi
                            ? ` (${targetGroupIds.length - maxPreviewAi} nhóm còn lại sẽ tự động tạo biến thể AI riêng ngay khi đăng!)`
                            : '';
                        showToast(`✨ Đã tạo ${successCount}/${previewGroupIds.length} biến thể AI chuyên nghiệp khác biệt!${extraNote}`, 'success');
                    } else {
                        showToast('Không thể tạo biến thể AI. Vui lòng kiểm tra log lỗi.', 'error');
                    }
                } finally {
                    setIsGeneratingVariations(false);
                }
            };

            // Regenerate a single group's AI variation without repeating other groups' openings
            const regenerateSingleGroupVariation = async (groupId) => {
                if (!content || !content.trim()) return;
                const targetGroupIds = getOrderedSelectedGroupIds();
                const idx = Math.max(0, targetGroupIds.indexOf(groupId));
                const groupName = groups.find(g => g.id === groupId)?.name || `Nhóm #${idx + 1}`;
                const currentImageKey = buildImageConfigKey(images, imagesPerPost, shuffleImages);

                const otherOpenings = Object.entries(groupVariations)
                    .filter(([id, v]) => id !== groupId && v && v.content)
                    .map(([, v]) => extractOpeningLine(v.content))
                    .filter(Boolean);
                const currentOpening = extractOpeningLine(groupVariations[groupId]?.content || '');
                if (currentOpening) otherOpenings.push(currentOpening);

                setGroupVariations(prev => ({
                    ...prev,
                    [groupId]: {
                        ...(prev[groupId] || {
                            sourceContent: content,
                            content,
                            images: selectImagesForPost(images, idx, imagesPerPost, shuffleImages),
                            imageConfigKey: currentImageKey,
                            postIndex: idx,
                            groupName
                        }),
                        isRewriting: true
                    }
                }));

                try {
                    const aiRes = await rewriteWithGemini(spinContent(content), {
                        groupName,
                        variationIndex: idx + Math.floor(Math.random() * 8) + 1,
                        totalVariations: Math.max(targetGroupIds.length, 1),
                        writingStyle,
                        avoidOpenings: otherOpenings
                    });
                    setGroupVariations(prev => ({
                        ...prev,
                        [groupId]: {
                            ...(prev[groupId] || {}),
                            sourceContent: content,
                            content: aiRes.text,
                            images: selectImagesForPost(images, idx, imagesPerPost, shuffleImages),
                            imageConfigKey: currentImageKey,
                            postIndex: idx,
                            groupName,
                            isAiRewritten: true,
                            isRewriting: false,
                            angleLabel: aiRes.angleLabel || 'Biến thể mới'
                        }
                    }));
                    showToast(`✨ Đã viết mới biến thể AI cho "${groupName}"!`, 'success');
                } catch (err) {
                    setGroupVariations(prev => ({
                        ...prev,
                        [groupId]: {
                            ...(prev[groupId] || {}),
                            isRewriting: false
                        }
                    }));
                    showToast(`Lỗi viết lại cho "${groupName}": ${err.message}`, 'error');
                }
            };

            // Cleanup typing interval on unmount
            useEffect(() => {
                return () => {
                    if (typingIntervalRef.current) {
                        clearInterval(typingIntervalRef.current);
                        typingIntervalRef.current = null;
                    }
                };
            }, []);

            // Helper: Smart Facebook Sales Content Formatter (splits dense emoji bullets, jammed hashtags & adds section spacing)
            const formatSalesContent = (text) => {
                if (!text) return "";
                const BULLET_LEAD_EMOJI = '(?:✨|⚡|🔥|💥|🎯|✅|✔️|☑️|👉|📌|📍|📞|☎️|📲|💬|💰|💵|🎁|🎉|🏷️|⭐|🌟|💎|🚀|🛡️|🎓|♻️|💳|🖥️|💻|📱|⏰|🕒|🏪|🏠|🚚|📦|❤️|🔹|🔸|▪️|•|📢|🔔|💡|🏆)';
                const PRICING_EMOJI_RE = /^(?:💰|💵|🎁|🏷️|💳|🎓|♻️)/u;
                const CONTACT_EMOJI_RE = /^(?:📍|📌|👉|🏪|🏠|📞|☎️|📲|⏰|🕒)/u;

                let normalized = text
                    .replace(/\r\n/g, '\n')
                    .replace(/\r/g, '\n')
                    .replace(/\u00A0/g, ' ');

                // 1. Separate hashtags jammed directly onto preceding text (e.g. "0355936679#CellphoneS")
                normalized = normalized.replace(/([^\s#\n])(#[\p{L}\p{N}_]+)/gu, '$1\n\n$2');

                // 2. Split "| <emoji> ..." into separate bullet lines (keep "Hotline: ... | Zalo: ..." on one line)
                const pipeBulletRe = new RegExp(`\\s*\\|\\s*(?=${BULLET_LEAD_EMOJI}\\s+\\S)`, 'gu');
                normalized = normalized.replace(pipeBulletRe, '\n');

                // 3. Split inline bullet emojis followed by space + text (preserve trailing headline emojis like "💻✨")
                const inlineBulletRe = new RegExp(`([^\\n])\\s*(${BULLET_LEAD_EMOJI}(?=\\s+[^\\s\\n]))`, 'gu');
                normalized = normalized
                    .split('\n')
                    .map((line) => {
                        const trimmed = line.trim();
                        if (!trimmed || /^#[\p{L}\p{N}_]/u.test(trimmed)) return trimmed;
                        return trimmed.replace(inlineBulletRe, '$1\n$2');
                    })
                    .join('\n');

                // 4. Clean whitespace and add breathing room between Hook, Features, Price/Promo, Contact, and Hashtags
                const rawLines = normalized.split('\n').map((l) => l.replace(/[ \t]{2,}/g, ' ').trim());
                const out = [];
                const getSectionType = (line) => {
                    if (!line) return 'empty';
                    if (/^#[\p{L}\p{N}_]/u.test(line)) return 'hashtag';
                    if (CONTACT_EMOJI_RE.test(line)) return 'contact';
                    if (PRICING_EMOJI_RE.test(line)) return 'pricing';
                    return 'body';
                };

                let prevNonEmptyType = null;
                for (let i = 0; i < rawLines.length; i++) {
                    const line = rawLines[i];
                    if (!line) {
                        if (out.length > 0 && out[out.length - 1] !== '') out.push('');
                        continue;
                    }
                    const currentType = prevNonEmptyType === null ? 'headline' : getSectionType(line);
                    const hasLeadingBlank = out.length > 0 && out[out.length - 1] === '';
                    if (prevNonEmptyType !== null && !hasLeadingBlank) {
                        const shouldAddBlank =
                            prevNonEmptyType === 'headline' ||
                            currentType === 'hashtag' ||
                            (currentType === 'pricing' && prevNonEmptyType !== 'pricing') ||
                            (currentType === 'contact' && prevNonEmptyType !== 'contact');
                        if (shouldAddBlank) out.push('');
                    }
                    out.push(line);
                    if (currentType !== 'empty') prevNonEmptyType = currentType;
                }

                return out.join('\n').replace(/\n{3,}/g, '\n\n').trim();
            };

            const openPromptModal = useCallback((mode = 'create', targetId = null, draftContent = '') => {
                setPromptModalState({ open: true, mode, targetId, draftContent });
            }, []);

            const handleSelectSavedPrompt = useCallback((promptId) => {
                if (!promptId || promptId === 'default') {
                    setActivePromptId('default');
                    setCustomPrompt(defaultPrompt);
                    showToast('Đang dùng Prompt mặc định hệ thống', 'info');
                    return;
                }
                const target = savedPrompts.find(p => p.id === promptId);
                if (!target) return;
                setActivePromptId(target.id);
                setCustomPrompt(target.content);
                showToast(`Đã chọn Prompt "${target.name}"`, 'success');
            }, [savedPrompts, defaultPrompt, showToast]);

            const handleSavePrompt = useCallback(({ id = null, name, content: promptText, applyNow = true }) => {
                const cleanName = (name || '').trim();
                const cleanContent = (promptText || '').trim();
                if (!cleanName || !cleanContent) return null;

                const nowIso = new Date().toISOString();
                if (id) {
                    const updatedItem = { id, name: cleanName, content: cleanContent, updatedAt: nowIso };
                    setSavedPrompts(prev => prev.map(p => (p.id === id ? { ...p, ...updatedItem } : p)));
                    if (applyNow || activePromptId === id) {
                        setActivePromptId(id);
                        setCustomPrompt(cleanContent);
                    }
                    showToast(`Đã cập nhật Prompt "${cleanName}"`, 'success');
                    return updatedItem;
                }

                const newItem = {
                    id: 'prompt_' + Date.now() + '_' + Math.random().toString(36).slice(2, 7),
                    name: cleanName,
                    content: cleanContent,
                    createdAt: nowIso,
                    updatedAt: nowIso
                };
                setSavedPrompts(prev => [newItem, ...prev]);
                if (applyNow) {
                    setActivePromptId(newItem.id);
                    setCustomPrompt(newItem.content);
                    showToast(`Đã lưu và áp dụng Prompt "${cleanName}"`, 'success');
                } else {
                    showToast(`Đã lưu Prompt "${cleanName}" vào thư viện`, 'success');
                }
                return newItem;
            }, [activePromptId, showToast]);

            const handleDeleteSavedPrompt = useCallback((promptId) => {
                const target = savedPrompts.find(p => p.id === promptId);
                setSavedPrompts(prev => prev.filter(p => p.id !== promptId));
                if (activePromptId === promptId) {
                    setActivePromptId('default');
                    setCustomPrompt(defaultPrompt);
                }
                if (target) {
                    showToast(`Đã xóa Prompt "${target.name}"`, 'info');
                }
            }, [savedPrompts, activePromptId, defaultPrompt, showToast]);

            // Server-side Gemini API to rewrite content with unique copywriting angles & anti-duplication guards
            const rewriteWithGemini = async (text, options = {}) => {
                if (!text || !text.trim()) {
                    return { text: '', model, angleLabel: '', angleId: '' };
                }

                const opts = typeof options === 'string' ? { groupName: options } : (options || {});
                const {
                    groupName = '',
                    variationIndex,
                    totalVariations,
                    writingStyle: requestedStyle = writingStyle,
                    avoidOpenings = []
                } = opts;

                const callRewriteApi = async (requestedModel) => {
                    const response = await fetch('/api/gemini/rewrite', {
                        method: 'POST',
                        headers: { 'Content-Type': 'application/json' },
                        body: JSON.stringify({
                            content: text,
                            model: requestedModel,
                            customPrompt: customPromptRef.current,
                            groupName: groupName,
                            variationIndex: variationIndex,
                            totalVariations: totalVariations,
                            writingStyle: requestedStyle,
                            avoidOpenings: avoidOpenings
                        })
                    });

                    const rawText = await response.text();
                    let data = {};
                    try { data = rawText ? JSON.parse(rawText) : {}; } catch (_) {}

                    if (!response.ok) {
                        const fallbackMsg = response.status === 504
                            ? 'Máy chủ Vercel phản hồi quá thời gian chờ (504).'
                            : (rawText && !rawText.trim().startsWith('<') ? rawText.trim().slice(0, 180) : `HTTP ${response.status}`);
                        const err = new Error(data.error || fallbackMsg);
                        err.status = response.status;
                        throw err;
                    }
                    return data;
                };

                try {
                    const varBadge = typeof variationIndex === 'number'
                        ? ` · Biến thể #${variationIndex + 1}${totalVariations ? `/${totalVariations}` : ''}`
                        : '';
                    addLog('info', `🤖 Gọi Gemini AI (${model}${varBadge}) cho "${groupName || 'bài viết'}"...`);

                    let data;
                    try {
                        data = await callRewriteApi(model);
                        if (!(data.rewritten || data.text || '').trim()) {
                            const emptyErr = new Error('AI trả về nội dung rỗng. Vui lòng thử lại.');
                            emptyErr.status = 502;
                            throw emptyErr;
                        }
                    } catch (firstErr) {
                        const isTimeoutOrTransient =
                            firstErr?.status === 504 ||
                            firstErr?.status === 502 ||
                            /timed out|504|502|nội dung rỗng|network/i.test(firstErr?.message || '');
                        if (isTimeoutOrTransient) {
                            const altModel = model === 'gemini-3.1-flash-lite' ? 'gemini-4-hydrogen' : 'gemini-3.1-flash-lite';
                            addLog('info', `⚡ Thử lại tự động bằng ${altModel}...`);
                            data = await callRewriteApi(altModel);
                        } else {
                            throw firstErr;
                        }
                    }

                    const result = (data.rewritten || data.text || '').trim();
                    if (!result) {
                        throw new Error('AI trả về nội dung rỗng. Vui lòng thử lại.');
                    }

                    const angleSuffix = data.angleLabel ? ` · Góc viết: ${data.angleLabel}` : '';
                    addLog('success', `✅ Gemini AI (${data.model || model}${angleSuffix}) đã viết xong (${result.length} ký tự)`);
                    return {
                        text: result,
                        model: data.model || model,
                        angleLabel: data.angleLabel || '',
                        angleId: data.angleId || ''
                    };
                } catch (error) {
                    console.error("AI API Error:", error);
                    addLog('error', `❌ Lỗi AI: ${error.message}`);
                    throw error;
                }
            };

            const sleep = (ms) => new Promise(r => setTimeout(r, ms));

            const handleTestGemini = async () => {
                if (!content.trim()) return showToast('Vui lòng nhập nội dung trước!', 'error');
                if (isRewriting) return;

                if (typingIntervalRef.current) {
                    clearInterval(typingIntervalRef.current);
                    typingIntervalRef.current = null;
                }

                setIsRewriting(true);
                addLog('info', '✍️ Đang tối ưu bài viết chuyên nghiệp bằng Gemini AI...');

                try {
                    const spinned = spinEnabled ? spinContent(content) : content;
                    const currentOpening = extractOpeningLine(content);

                    const aiRes = await rewriteWithGemini(spinned, {
                        groupName: 'Tối ưu bài viết chính',
                        writingStyle,
                        avoidOpenings: currentOpening ? [currentOpening] : []
                    });
                    const rewritten = aiRes.text;

                    if (rewritten && rewritten.trim()) {
                        const isIdentical = rewritten.trim() === content.trim() || rewritten.trim() === spinned.trim();
                        if (isIdentical) {
                            addLog('warning', '⚠️ AI trả về nội dung tương đồng với bản gốc.');
                        } else {
                            addLog('success', `✅ Đã tối ưu bài viết chuyên nghiệp (${aiRes.angleLabel || 'Copywriting AI'} · ${rewritten.length} ký tự)`);
                        }

                        // Fast smooth typing effect with guaranteed cleanup
                        setContent('');
                        let i = 0;
                        const step = Math.max(2, Math.ceil(rewritten.length / 80));
                        typingIntervalRef.current = setInterval(() => {
                            i = Math.min(rewritten.length, i + step);
                            setContent(rewritten.substring(0, i));
                            if (i >= rewritten.length) {
                                clearInterval(typingIntervalRef.current);
                                typingIntervalRef.current = null;
                                setIsRewriting(false);
                                showToast(
                                    isIdentical
                                        ? 'Đã cập nhật nội dung!'
                                        : `✨ Đã tối ưu bài viết chuyên nghiệp (${aiRes.angleLabel || 'AI'})!`,
                                    isIdentical ? 'info' : 'success'
                                );
                            }
                        }, 16);
                    } else {
                        setIsRewriting(false);
                        addLog('error', '❌ AI không trả về nội dung hợp lệ.');
                        showToast('AI không thể viết lại nội dung. Kiểm tra log để biết chi tiết.', 'warning');
                    }
                } catch (err) {
                    setIsRewriting(false);
                    addLog('error', `❌ Lỗi viết lại: ${err.message}`);
                    showToast(`Lỗi viết lại: ${err.message}`, 'error');
                }
            };

            const handleStopPost = () => {
                if (!isPosting) return;
                stopPostingRef.current = true;
                abortAllPendingPosts();
                setPostingCountdown(null);
                setIsPosting(false);
                addLog('warning', '⏹️ Đã dừng chiến dịch đăng bài theo yêu cầu.');
                showToast('⏹️ Đã dừng chiến dịch đăng bài.', 'warning');
            };

            const handleStartPost = async () => {
                if (isPosting) {
                    return showToast('Đang trong tiến trình đăng bài!', 'warning');
                }
                if (!content.trim()) {
                    return showToast('Vui lòng nhập nội dung bài viết!', 'error');
                }
                if (selectedGroups.size === 0) {
                    return showToast('Vui lòng chọn ít nhất 1 nhóm!', 'error');
                }

                // Subscription Check (Admin accounts are permanently Pro)
                if (userRole !== 'admin') {
                    if (effectiveSubscription.plan === 'free' && selectedGroups.size > 3) {
                        return showToast('Gói MIỄN PHÍ chỉ được chọn tối đa 3 nhóm. Vui lòng nâng cấp!', 'error');
                    }
                    if (effectiveSubscription.plan !== 'free' && !isSubscriptionActive()) {
                        return showToast('Gói dịch vụ đã hết hạn. Vui lòng gia hạn để tiếp tục!', 'error');
                    }
                }

                stopPostingRef.current = false;
                setProgress(0);
                setIsPosting(true);
                if (typeof window !== 'undefined' && window.innerWidth < 1024) {
                    setMobilePostTab('progress');
                    try { window.scrollTo({ top: 0, behavior: 'smooth' }); } catch (_) {}
                }

                const isSimulated = !extensionStatus;
                const effectiveImgCount = getEffectiveImageCount(images.length, imagesPerPost);
                const campaignImageSummary = images.length > 0
                    ? ` · ${effectiveImgCount}/${images.length} ảnh (${shuffleImages ? 'xáo trộn' : (effectiveImgCount < images.length ? 'xoay vòng' : 'giữ thứ tự')})`
                    : '';
                showToast(
                    isSimulated
                        ? `🧪 Đang mô phỏng đăng bài lên ${selectedGroups.size} nhóm (chế độ xem trước)...`
                        : `🚀 Bắt đầu đăng lên ${selectedGroups.size} nhóm${spinEnabled ? ' (AI tạo bài riêng từng nhóm)' : ''}...`,
                    'info'
                );
                addLog(
                    'info',
                    isSimulated
                        ? `🧪 Chế độ xem trước (chưa kết nối Extension): mô phỏng chiến dịch ${selectedGroups.size} nhóm${campaignImageSummary}`
                        : `🚀 Bắt đầu chiến dịch đăng bài lên ${selectedGroups.size} nhóm${spinEnabled ? ' · Bật AI chống spam cho từng nhóm' : ''}${campaignImageSummary}`
                );

                const groupsToPost = groups.filter(g => selectedGroups.has(g.id));
                const total = groupsToPost.length;
                let successCount = 0;
                const expectedImageKey = buildImageConfigKey(images, imagesPerPost, shuffleImages);

                // Track openings & normalized content across all groups in this run so zero duplicates are posted
                const usedOpenings = [];
                const usedNormalizedBodies = new Set();
                const normalizeForDupCheck = (str) => (str || '').toLowerCase().replace(/\s+/g, ' ').trim();

                try {
                    for (let i = 0; i < total; i++) {
                        if (stopPostingRef.current) break;

                        const group = groupsToPost[i];

                        // 1. Prepare images according to user's fixed/all count & shuffle/sequential rotation config
                        const existingVar = groupVariations[group.id];
                        const hasFreshVarImages = Boolean(
                            existingVar &&
                            existingVar.imageConfigKey === expectedImageKey &&
                            (shuffleImages || existingVar.postIndex === i)
                        );
                        const uniqueImagesList = hasFreshVarImages
                            ? existingVar.images
                            : selectImagesForPost(images, i, imagesPerPost, shuffleImages);
                        const uniqueImages = (uniqueImagesList || []).map(img => img.data);
                        const imageLogNote = images.length > 0
                            ? (shuffleImages
                                ? `${uniqueImages.length}/${images.length} ảnh · xáo trộn`
                                : (uniqueImages.length < images.length
                                    ? `${uniqueImages.length}/${images.length} ảnh · xoay vòng ${formatRotationRange(images.length, i, imagesPerPost)}`
                                    : `${uniqueImages.length} ảnh`))
                            : '0 ảnh';

                        let uniqueContent = '';

                        if (spinEnabled) {
                            const hasFreshPreGeneratedAi =
                                existingVar &&
                                existingVar.isAiRewritten &&
                                existingVar.sourceContent === content &&
                                existingVar.content &&
                                existingVar.content.trim().length > 0 &&
                                !usedNormalizedBodies.has(normalizeForDupCheck(existingVar.content));

                            if (hasFreshPreGeneratedAi) {
                                uniqueContent = formatSalesContent(existingVar.content);
                                addLog('info', `✨ Dùng biến thể AI đã tạo sẵn (${existingVar.angleLabel || `Biến thể #${i + 1}`}) cho "${group.name}"`);
                            } else {
                                addLog('info', `✨ [Chống spam AI ${i + 1}/${total}] Đang viết biến thể chuyên nghiệp riêng cho "${group.name}"...`);
                                setGroupVariations(prev => ({
                                    ...prev,
                                    [group.id]: {
                                        ...(prev[group.id] || { sourceContent: content, content, images: uniqueImagesList, groupName: group.name }),
                                        isRewriting: true
                                    }
                                }));

                                try {
                                    const baseSpinned = spinContent(content);
                                    const aiRes = await rewriteWithGemini(baseSpinned, {
                                        groupName: group.name,
                                        variationIndex: i,
                                        totalVariations: total,
                                        writingStyle,
                                        avoidOpenings: usedOpenings
                                    });
                                    if (stopPostingRef.current) break;
                                    uniqueContent = formatSalesContent(aiRes.text);

                                    setGroupVariations(prev => ({
                                        ...prev,
                                        [group.id]: {
                                            ...(prev[group.id] || {}),
                                            sourceContent: content,
                                            content: uniqueContent,
                                            images: uniqueImagesList,
                                            groupName: group.name,
                                            isAiRewritten: true,
                                            isRewriting: false,
                                            angleLabel: aiRes.angleLabel || `Biến thể #${i + 1}`
                                        }
                                    }));
                                } catch (aiErr) {
                                    setGroupVariations(prev => ({
                                        ...prev,
                                        [group.id]: {
                                            ...(prev[group.id] || {}),
                                            isRewriting: false
                                        }
                                    }));
                                    addLog('error', `❌ Dừng đăng nhóm "${group.name}" để tránh đăng trùng lặp spam vì AI gặp lỗi: ${aiErr.message}`);
                                    showToast(`Lỗi AI ở nhóm "${group.name}": ${aiErr.message}`, 'error');
                                    continue;
                                }
                            }

                            const openingLine = extractOpeningLine(uniqueContent);
                            if (openingLine) usedOpenings.push(openingLine);
                            usedNormalizedBodies.add(normalizeForDupCheck(uniqueContent));
                        } else {
                            uniqueContent = formatSalesContent(existingVar?.content || content);
                        }

                        if (stopPostingRef.current) break;

                        let postResult = { success: false };

                        if (isSimulated) {
                            addLog('info', `🧪 [Mô phỏng] Đang đăng lên: ${group.name} (${uniqueContent.length} ký tự, ${imageLogNote})`);
                            await sleep(600);
                            if (stopPostingRef.current) break;
                            postResult = { success: true };
                            addLog('success', `✅ Đăng bài OK: ${group.name} (Mô phỏng)`, group.url || `https://www.facebook.com/groups/${group.id}`);
                        } else {
                            // 2. Send Post Command to Chrome Extension
                            window.postMessage({
                                type: 'POST_TO_GROUP',
                                groupId: String(group.id),
                                groupUrl: group.url || `https://www.facebook.com/groups/${group.id}`,
                                content: uniqueContent,
                                images: uniqueImages,
                                postMode: postMode
                            }, '*');

                            addLog('info', `📤 Đang đăng lên: ${group.name} (${uniqueContent.length} ký tự, ${imageLogNote})`);

                            // 3. Wait for actual POST_SUCCESS or POST_ERROR response
                            try {
                                postResult = await waitForPostResult(group.id, 180000);
                            } catch (e) {
                                addLog('error', `⏰ Timeout đăng nhóm ${group.name}`);
                            }
                        }

                        if (stopPostingRef.current) break;

                        if (postResult.success) {
                            successCount++;
                        }

                        // Strict Progress: Only reach 100% if ALL posts succeed
                        setProgress(Math.round((successCount / total) * 100));

                        // 4. Countdown AFTER post result (before next group)
                        if (i < total - 1 && !stopPostingRef.current) {
                            try {
                                const savedMin = isSimulated ? 1 : (Number(storage.get('fb_delay_min', 60)) || 10);
                                const savedMax = isSimulated ? 2 : (Number(storage.get('fb_delay_max', 120)) || 30);
                                const dMax = savedMax > savedMin ? savedMax : (savedMin + (isSimulated ? 1 : 30));

                                const delaySec = Math.floor(Math.random() * (dMax - savedMin + 1)) + savedMin;
                                setPostingCountdown({ current: delaySec, total: delaySec });
                                for (let s = delaySec; s > 0; s--) {
                                    if (stopPostingRef.current) break;
                                    setPostingCountdown({ current: s, total: delaySec });
                                    const statusMsg = postResult.success
                                        ? `✅ Đăng xong! Đợi ${s}s trước nhóm tiếp theo...`
                                        : `⏳ Đợi ${s}s trước nhóm tiếp theo...`;
                                    addLog('info', statusMsg);
                                    await sleep(1000);
                                }
                                setPostingCountdown(null);
                            } catch (e) {
                                console.error('Delay Error:', e);
                                setPostingCountdown(null);
                                await sleep(1000);
                            }
                        }
                    }

                    if (!stopPostingRef.current) {
                        addLog('success', `🎉 Hoàn tất chiến dịch: ${successCount}/${total} nhóm thành công.`);
                        showToast(`🎉 Hoàn tất: ${successCount}/${total} nhóm thành công!`, successCount === total ? 'success' : 'warning');
                    }
                } finally {
                    setPostingCountdown(null);
                    setIsPosting(false);
                }
            };

            const handleEnterPreviewMode = () => {
                setPreviewMode(true);
                storage.set('preview_mode', true);
                if (!googleUser) {
                    const guestUser = {
                        id: 'local_demo_user',
                        uid: 'local_demo_user',
                        sub: 'local_demo_user',
                        name: 'Khách trải nghiệm',
                        displayName: 'Khách trải nghiệm',
                        email: 'demo@autopost.local',
                        picture: '',
                        photoURL: '',
                        isFirebaseAuth: false
                    };
                    localStorage.setItem('autopost_local_user', JSON.stringify(guestUser));
                    storage.set('google_user', guestUser);
                    setGoogleUser(guestUser);
                    fetch('/api/users/sync', {
                        method: 'POST',
                        headers: { 'Content-Type': 'application/json' },
                        body: JSON.stringify({
                            id: guestUser.uid,
                            email: guestUser.email,
                            displayName: guestUser.displayName,
                            photoURL: ''
                        })
                    }).catch(() => {});
                }
                if (!fbUser) {
                    const demoFb = {
                        userName: 'Tài khoản Facebook (Xem trước)',
                        userId: 'preview_fb',
                        userAvatar: ''
                    };
                    setFbUser(demoFb);
                }
                showToast('🚀 Đã vào bảng điều khiển! Bạn có thể dùng thử ngay hoặc cài Extension để đăng thật.', 'info');
            };

            const currentSetupStep = (() => {
                if (!googleUser) return 0;
                if (!fbUser) return 1;
                return 2;
            })();

            const isFullySetup = previewMode || currentSetupStep === 2;

            if (!authInitialized) {
                return (
                    <div className="min-h-screen flex flex-col items-center justify-center bg-background-light dark:bg-background-dark transition-colors duration-300">
                        <div className="flex flex-col items-center gap-4">
                            <div className="relative flex items-center justify-center w-16 h-16 rounded-2xl bg-gradient-to-tr from-primary to-indigo-600 shadow-lg shadow-primary/20 animate-pulse">
                                <span className="material-symbols-outlined text-white text-[32px]">offline_share</span>
                            </div>
                            <h1 className="text-lg font-bold bg-gradient-to-r from-primary to-indigo-500 bg-clip-text text-transparent">
                                AutoPost Pro
                            </h1>
                            <div className="w-6 h-6 border-2 border-primary border-t-transparent rounded-full animate-spin mt-2" />
                        </div>
                    </div>
                );
            }

            return (
                <ThemeContext.Provider value={{ theme, setTheme }}>
                    <LanguageContext.Provider value={{ lang, setLang, t }}>
                        <AppContext.Provider value={{ showToast, addLog }}>
                            <div className="min-h-screen flex flex-col bg-background-light dark:bg-background-dark text-text-main font-display antialiased transition-colors duration-300 selection:bg-primary/20 selection:text-primary">
                                {(!previewMode && activePage !== 'subscription' && (!extensionStatus || !googleUser)) ? (
                                    <div className="flex-1 flex flex-col items-center justify-center">
                                        <SetupWizard
                                            t={t}
                                            extensionStatus={extensionStatus}
                                            googleUser={googleUser}
                                            onGoogleLogin={handleGoogleLogin}
                                            subscription={subscription}
                                            fbUser={fbUser}
                                            onFBConnect={() => window.postMessage({ type: 'OPEN_FACEBOOK' }, '*')}
                                            groups={groups}
                                            onScanGroups={handleScan}
                                            isScanningGroups={isScanningGroups}
                                            setActivePage={setActivePage}
                                            onEnterPreview={handleEnterPreviewMode}
                                        />
                                    </div>
                                ) : (
                                    <>
                                        <Header 
                                            extensionStatus={extensionStatus} 
                                            fbUser={fbUser} 
                                            setFbUser={setFbUser} 
                                            googleUser={googleUser} 
                                            onGoogleLogin={handleGoogleLogin} 
                                            onGoogleLogout={handleGoogleLogout} 
                                            subscription={effectiveSubscription} 
                                            userRole={userRole} 
                                            setActivePage={setActivePage} 
                                            getSubscriptionTimeLeft={getSubscriptionTimeLeft}
                                            sidebarCollapsed={sidebarCollapsed}
                                            settings={settings}
                                        />
                                        <div className="flex flex-1">
                                            {/* Professional Collapsible Sidebar */}
                                            <aside className={`hidden lg:flex flex-col bg-white dark:bg-slate-900 border-r border-gray-200 dark:border-slate-800 fixed top-0 left-0 h-screen z-[60] transition-all duration-300 ease-out ${sidebarCollapsed ? 'w-14' : 'w-52'}`}>
                                                <div className={`h-16 flex items-center border-b border-gray-200 dark:border-slate-800 ${sidebarCollapsed ? 'justify-center px-2' : 'px-3 gap-2'}`}>
                                                    <div className="w-9 h-9 rounded-xl bg-primary/10 flex items-center justify-center flex-shrink-0 overflow-hidden">
                                                        {settings.logoUrl ? (
                                                            <img src={settings.logoUrl} className="w-full h-full object-cover" alt="Logo" />
                                                        ) : (
                                                            <span className="material-symbols-outlined text-primary text-xl">rocket_launch</span>
                                                        )}
                                                    </div>
                                                    {!sidebarCollapsed && (
                                                        <div className="overflow-hidden">
                                                            <span className="font-bold text-text-main dark:text-white text-sm block leading-tight">{settings.appName || 'AutoPost Pro'}</span>
                                                            <span className="text-[10px] text-text-secondary">Enterprise</span>
                                                        </div>
                                                    )}
                                                </div>
                                                <button onClick={() => { setSidebarCollapsed(prev => { storage.set('sidebar_collapsed', !prev); return !prev; }); }} className="absolute -right-3 top-4 w-6 h-6 bg-white dark:bg-slate-800 border border-gray-200 dark:border-slate-700 rounded-full shadow-md flex items-center justify-center hover:bg-gray-50 dark:hover:bg-slate-700 transition-all z-10">
                                                    <span className={`material-symbols-outlined text-sm text-gray-500 transition-transform duration-300 ${sidebarCollapsed ? 'rotate-180' : ''}`}>chevron_left</span>
                                                </button>
                                                <nav className={`flex-1 py-3 space-y-1 ${sidebarCollapsed ? 'px-1.5' : 'px-2'}`}>
                                                    <a href="/" className={`w-full flex items-center rounded-lg text-left transition-all ${sidebarCollapsed ? 'justify-center p-2.5' : 'gap-3 px-3 py-2.5'} ${activePage === 'post' ? 'bg-primary text-white' : 'text-gray-600 dark:text-gray-400 hover:bg-gray-100 dark:hover:bg-slate-800'}`} title={t('nav_post')}>
                                                        <span className="material-symbols-outlined text-xl flex-shrink-0">edit_note</span>
                                                        {!sidebarCollapsed && <span className="font-medium text-sm whitespace-nowrap">{t('nav_post')}</span>}
                                                    </a>
                                                    <a href="/share" className={`w-full flex items-center rounded-lg text-left transition-all ${sidebarCollapsed ? 'justify-center p-2.5' : 'gap-3 px-3 py-2.5'} ${activePage === 'share' ? 'bg-gradient-to-r from-purple-500 to-pink-500 text-white' : 'text-gray-600 dark:text-gray-400 hover:bg-gray-100 dark:hover:bg-slate-800'}`} title={t('nav_share')}>
                                                        <span className="material-symbols-outlined text-xl flex-shrink-0">share</span>
                                                        {!sidebarCollapsed && <span className="font-medium text-sm whitespace-nowrap">{t('nav_share')}</span>}
                                                    </a>
                                                    <div className={`my-2 ${sidebarCollapsed ? 'mx-1' : 'mx-0'}`}><div className="border-t border-gray-200 dark:border-slate-700"></div></div>
                                                    <a href="/pricing" className={`w-full flex items-center rounded-lg text-left transition-all ${sidebarCollapsed ? 'justify-center p-2.5' : 'gap-3 px-3 py-2.5'} ${activePage === 'subscription' ? 'bg-gradient-to-r from-amber-500 to-orange-500 text-white shadow-lg shadow-amber-500/20' : 'text-gray-600 dark:text-gray-400 hover:bg-gray-100 dark:hover:bg-slate-800'}`} title={t('nav_subscription')}>
                                                        <span className="material-symbols-outlined text-xl flex-shrink-0">workspace_premium</span>
                                                        {!sidebarCollapsed && (
                                                            <div className="flex flex-col">
                                                                <span className="font-medium text-sm whitespace-nowrap">{t('nav_subscription')}</span>
                                                                {effectiveSubscription.plan !== 'free' && isSubscriptionActive() && (
                                                                    <span className={`text-[9px] font-bold uppercase tracking-wider ${activePage === 'subscription' ? 'text-white/70' : 'text-amber-500'}`}>
                                                                        {userRole === 'admin' ? 'PRO · Vĩnh viễn' : effectiveSubscription.plan}
                                                                    </span>
                                                                )}
                                                            </div>
                                                        )}
                                                    </a>
                                                </nav>
                                                <div className={`p-2 border-t border-gray-200 dark:border-slate-800 ${sidebarCollapsed ? 'flex flex-col items-center gap-1.5' : 'space-y-2'}`}>
                                                    <div className={`flex items-center justify-between gap-2 ${sidebarCollapsed ? 'justify-center' : ''}`}>
                                                        <div className="flex items-center gap-2 min-w-0">
                                                            <span className={`w-2 h-2 rounded-full flex-shrink-0 ${extensionStatus ? 'bg-emerald-500' : 'bg-red-500'}`}></span>
                                                            {!sidebarCollapsed && <span className="text-xs text-gray-500 truncate">{extensionStatus ? 'Extension Active' : 'Extension Not Found'}</span>}
                                                        </div>
                                                    </div>
                                                    <button
                                                        type="button"
                                                        onClick={async () => {
                                                            try {
                                                                const { filename, kb } = await downloadExtensionZip('4.3');
                                                                showToast(`Đã tải ${filename} (${kb} KB)! Hãy gỡ bản cũ trong chrome://extensions rồi nạp thư mục fb-tool-ext-v4.3.`, 'success');
                                                            } catch (e) {
                                                                showToast(e?.message || 'Lỗi tải Extension v4.3', 'error');
                                                            }
                                                        }}
                                                        title="Tải bản cập nhật Extension v4.3 (tự động cập nhật tên cá nhân & Trang khi đổi tài khoản Facebook)"
                                                        className={`w-full flex items-center rounded-lg text-primary bg-primary/10 hover:bg-primary/20 transition-colors font-semibold ${sidebarCollapsed ? 'justify-center p-1.5' : 'justify-center gap-1.5 px-2 py-1.5 text-[11px]'}`}
                                                    >
                                                        <span className="material-symbols-outlined text-[15px]">download</span>
                                                        {!sidebarCollapsed && <span>Tải Extension v4.3</span>}
                                                    </button>
                                                    {!sidebarCollapsed && extensionStatus && installedExtVersion && (
                                                        <div className={`mt-1.5 px-2 py-1 rounded-md text-[10px] font-semibold flex items-center justify-between ${installedExtVersion === REQUIRED_EXT_VERSION && duplicateExtCount <= 1 ? 'bg-emerald-50 dark:bg-emerald-950/30 text-emerald-700 dark:text-emerald-400' : 'bg-rose-50 dark:bg-rose-950/30 text-rose-600 dark:text-rose-400'}`}>
                                                            <span>Đang chạy: v{installedExtVersion}</span>
                                                            <span>{installedExtVersion === REQUIRED_EXT_VERSION && duplicateExtCount <= 1 ? 'Mới nhất' : 'Cần cập nhật'}</span>
                                                        </div>
                                                    )}
                                                    {fbUser && (() => {
                                                        const activeIdentity = resolveActiveIdentity(fbUser, selectedPage);
                                                        return (
                                                        <div className={`mt-2 flex items-center justify-between gap-2 p-1.5 rounded-lg bg-gray-50 dark:bg-slate-800/50 border border-gray-100 dark:border-slate-700/50 ${sidebarCollapsed ? 'justify-center' : ''}`}>
                                                            <div className="flex items-center gap-2 overflow-hidden">
                                                                {activeIdentity.avatar ? (
                                                                    <div className="w-6 h-6 rounded-full bg-gray-200 dark:bg-slate-700 bg-cover bg-center flex-shrink-0 border border-white dark:border-slate-600 shadow-sm" style={{ backgroundImage: `url(${activeIdentity.avatar})` }}></div>
                                                                ) : (
                                                                    <div className={`w-6 h-6 rounded-full text-white text-[10px] font-bold flex items-center justify-center flex-shrink-0 border border-white dark:border-slate-600 shadow-sm ${activeIdentity.isPage ? 'bg-gradient-to-tr from-purple-500 to-indigo-600' : 'bg-gradient-to-tr from-blue-500 to-indigo-600'}`}>
                                                                        {activeIdentity.name.charAt(0).toUpperCase()}
                                                                    </div>
                                                                )}
                                                                {!sidebarCollapsed && <span className="text-[10px] font-bold text-gray-700 dark:text-gray-300 truncate" title={activeIdentity.name}>{activeIdentity.name}</span>}
                                                            </div>
                                                            {!sidebarCollapsed && (
                                                                <button
                                                                    onClick={() => {
                                                                        setFbUser(null);
                                                                        setFbPages([]);
                                                                        setSelectedPage(null);
                                                                        setGroups([]);
                                                                        setSelectedGroups(new Set());
                                                                        storage.remove('fb_user_info');
                                                                        storage.remove('fb_pages');
                                                                        storage.remove('last_selected_page');
                                                                        storage.remove('fb_groups');
                                                                        storage.remove('fb_selected_groups');
                                                                        showToast('Đã đăng xuất Facebook', 'info');
                                                                    }}
                                                                    className="p-1 text-gray-400 hover:text-red-500 transition-colors rounded-md"
                                                                    title={t('logout')}
                                                                >
                                                                    <span className="material-symbols-outlined text-[14px]">logout</span>
                                                                </button>
                                                            )}
                                                        </div>
                                                        );
                                                    })()}
                                                </div>
                                            </aside>

                                            {/* Main Content Area */}
                                            <main className={`flex-1 pt-3.5 pb-24 lg:py-8 px-3 ${sidebarCollapsed ? 'lg:ml-14' : 'lg:ml-52'} sm:px-6 lg:px-8 w-full min-w-0`}>

                                                {/* POST PAGE */}
                                                {activePage === 'post' && (
                                                    !isFullySetup ? (
                                                        <SetupWizard
                                                            t={t}
                                                            extensionStatus={extensionStatus}
                                                            googleUser={googleUser}
                                                            onGoogleLogin={handleGoogleLogin}
                                                            subscription={subscription}
                                                            fbUser={fbUser}
                                                            onFBConnect={() => window.postMessage({ type: 'OPEN_FACEBOOK' }, '*')}
                                                            groups={groups}
                                                            onScanGroups={handleScan}
                                                            isScanningGroups={isScanningGroups}
                                                            setActivePage={setActivePage}
                                                            onEnterPreview={handleEnterPreviewMode}
                                                        />
                                                    ) : (
                                                        <>
                                                            <div className="mb-3.5 sm:mb-6 lg:mb-8">
                                                                <h1 className="hidden lg:block text-3xl font-bold tracking-tight text-text-main dark:text-white mb-1.5">{t('nav_post')}</h1>
                                                                <p className="hidden lg:block text-text-secondary text-sm">{t('campaign_desc')}</p>

                                                                {/* Mobile Workspace Segmented Switcher */}
                                                                <div className="lg:hidden grid grid-cols-3 gap-1 p-1 bg-slate-200/70 dark:bg-slate-800/90 rounded-2xl border border-slate-200/80 dark:border-slate-700/80">
                                                                    <button
                                                                        type="button"
                                                                        onClick={() => setMobilePostTab('compose')}
                                                                        className={`flex items-center justify-center gap-1.5 min-h-[42px] px-2 rounded-xl text-xs font-bold transition-all whitespace-nowrap ${mobilePostTab === 'compose' ? 'bg-white dark:bg-slate-700 text-primary dark:text-white shadow-sm' : 'text-slate-600 dark:text-slate-400'}`}
                                                                    >
                                                                        <span className="material-symbols-outlined text-[17px]">edit_note</span>
                                                                        <span>Soạn bài</span>
                                                                    </button>
                                                                    <button
                                                                        type="button"
                                                                        onClick={() => setMobilePostTab('groups')}
                                                                        className={`flex items-center justify-center gap-1.5 min-h-[42px] px-2 rounded-xl text-xs font-bold transition-all whitespace-nowrap ${mobilePostTab === 'groups' ? 'bg-white dark:bg-slate-700 text-primary dark:text-white shadow-sm' : 'text-slate-600 dark:text-slate-400'}`}
                                                                    >
                                                                        <span className="material-symbols-outlined text-[17px]">groups</span>
                                                                        <span className="tabular-nums">Nhóm ({selectedGroups.size})</span>
                                                                    </button>
                                                                    <button
                                                                        type="button"
                                                                        onClick={() => setMobilePostTab('progress')}
                                                                        className={`flex items-center justify-center gap-1.5 min-h-[42px] px-2 rounded-xl text-xs font-bold transition-all whitespace-nowrap ${mobilePostTab === 'progress' ? 'bg-white dark:bg-slate-700 text-primary dark:text-white shadow-sm' : 'text-slate-600 dark:text-slate-400'}`}
                                                                    >
                                                                        <span className={`material-symbols-outlined text-[17px] ${isPosting ? 'text-emerald-500 animate-spin' : ''}`}>{isPosting ? 'progress_activity' : 'terminal'}</span>
                                                                        <span className="tabular-nums">{isPosting ? `${progress}%` : 'Tiến độ'}</span>
                                                                    </button>
                                                                </div>
                                                            </div>
                                                            <div className="grid grid-cols-1 lg:grid-cols-12 gap-4 sm:gap-6 lg:gap-8 items-start">
                                                                <div className={`${mobilePostTab === 'groups' ? 'hidden lg:flex' : 'flex'} lg:col-span-8 flex-col gap-4 sm:gap-6`}>
                                                                    <div className={mobilePostTab === 'compose' ? 'flex flex-col gap-4 sm:gap-6' : 'hidden lg:flex lg:flex-col lg:gap-6'}>
                                                                        <ContentEditor
                                                                            content={content}
                                                                            onContentChange={setContent}
                                                                            onFormatContent={() => {
                                                                                if (!content || !content.trim()) return;
                                                                                const formatted = formatSalesContent(content);
                                                                                setContent(formatted);
                                                                                showToast('Đã tối ưu bố cục & tự động xuống dòng chuẩn Facebook!', 'success');
                                                                            }}
                                                                            images={images}
                                                                            onImagesChange={setImages}
                                                                            imagesPerPost={imagesPerPost}
                                                                            setImagesPerPost={setImagesPerPost}
                                                                            shuffleImages={shuffleImages}
                                                                            setShuffleImages={setShuffleImages}
                                                                            onRerollImages={rerollGroupImages}
                                                                            onTestAI={handleTestGemini}
                                                                            spinEnabled={spinEnabled}
                                                                            setSpinEnabled={setSpinEnabled}
                                                                            isRewriting={isRewriting}
                                                                            t={t}
                                                                            fbUser={fbUser}
                                                                            groups={groups}
                                                                            selectedGroups={selectedGroups}
                                                                            groupVariations={groupVariations}
                                                                            onRegenerateVariations={regenerateVariations}
                                                                            onRegenerateSingleGroup={regenerateSingleGroupVariation}
                                                                            isGeneratingVariations={isGeneratingVariations}
                                                                            writingStyle={writingStyle}
                                                                            setWritingStyle={setWritingStyle}
                                                                            savedPrompts={savedPrompts}
                                                                            activePromptId={activePromptId}
                                                                            onSelectPrompt={handleSelectSavedPrompt}
                                                                            onOpenPromptModal={openPromptModal}
                                                                            selectedPage={selectedPage}
                                                                            setSelectedPage={setSelectedPage}
                                                                            fbPages={fbPages}
                                                                            onFetchPages={handleFetchPages}
                                                                            isFetchingPages={isFetchingPages}
                                                                        />

                                                                        {/* Mobile Collapsible Settings Header */}
                                                                        <button
                                                                            type="button"
                                                                            onClick={() => setMobileSettingsOpen(!mobileSettingsOpen)}
                                                                            className="lg:hidden w-full flex items-center justify-between gap-3 px-4 py-3.5 min-h-[48px] bg-card-light dark:bg-slate-800 rounded-2xl shadow-card ring-1 ring-border-light/50 text-left transition-colors active:scale-[0.99]"
                                                                        >
                                                                            <div className="flex items-center gap-2.5 min-w-0">
                                                                                <div className="w-8 h-8 rounded-lg bg-indigo-50 dark:bg-indigo-900/30 text-indigo-600 dark:text-indigo-400 flex items-center justify-center flex-shrink-0">
                                                                                    <span className="material-symbols-outlined text-[18px]">tune</span>
                                                                                </div>
                                                                                <div className="min-w-0">
                                                                                    <p className="text-xs font-bold text-text-main dark:text-white leading-tight">Cài đặt Delay &amp; Gemini AI</p>
                                                                                    <p className="text-[11px] text-text-secondary truncate mt-0.5 tabular-nums">
                                                                                        {safeDelayMin}–{safeDelayMax}s · {model === 'gemini-4-hydrogen' ? 'Gemini 4 Hydrogen' : 'Flash Lite'}
                                                                                    </p>
                                                                                </div>
                                                                            </div>
                                                                            <span className="material-symbols-outlined text-[20px] text-text-secondary transition-transform duration-200 flex-shrink-0" style={{ transform: mobileSettingsOpen ? 'rotate(180deg)' : 'none' }}>
                                                                                expand_more
                                                                            </span>
                                                                        </button>

                                                                        <div className={`${mobileSettingsOpen ? 'grid' : 'hidden lg:grid'} grid-cols-1 md:grid-cols-2 gap-4 sm:gap-6`}>
                                                                            <SettingsDelay delayMin={safeDelayMin} setDelayMin={setSafeDelayMin} delayMax={safeDelayMax} setDelayMax={setSafeDelayMax} postingCountdown={postingCountdown} postMode={postMode} setPostMode={setPostMode} t={t} />
                                                                            <SettingsAI 
                                                                                model={model} 
                                                                                setModel={setModel} 
                                                                                writingStyle={writingStyle} 
                                                                                setWritingStyle={setWritingStyle} 
                                                                                customPrompt={customPrompt} 
                                                                                setCustomPrompt={setCustomPrompt} 
                                                                                defaultPrompt={defaultPrompt}
                                                                                savedPrompts={savedPrompts}
                                                                                activePromptId={activePromptId}
                                                                                onSelectPrompt={handleSelectSavedPrompt}
                                                                                onOpenPromptModal={openPromptModal}
                                                                                onSavePrompt={handleSavePrompt}
                                                                                t={t} 
                                                                                addLog={addLog} 
                                                                                showToast={showToast} 
                                                                            />
                                                                        </div>

                                                                        {/* Mobile Quick Action Footer on Compose Tab */}
                                                                        <div className="lg:hidden flex items-center gap-2.5">
                                                                            {isPosting ? (
                                                                                <>
                                                                                    <button
                                                                                        type="button"
                                                                                        onClick={() => setMobilePostTab('progress')}
                                                                                        className="flex-1 min-h-[48px] px-4 rounded-xl bg-primary text-white font-bold text-sm flex items-center justify-center gap-2 shadow-lg active:scale-[0.98] transition-all"
                                                                                    >
                                                                                        <span className="material-symbols-outlined text-[18px] animate-spin">progress_activity</span>
                                                                                        <span className="tabular-nums">Xem tiến độ ({progress}%)</span>
                                                                                    </button>
                                                                                    <button
                                                                                        type="button"
                                                                                        onClick={handleStopPost}
                                                                                        className="min-h-[48px] px-4 rounded-xl bg-rose-500 hover:bg-rose-600 text-white font-bold text-sm flex items-center justify-center gap-1.5 shadow-lg active:scale-[0.98] transition-all"
                                                                                    >
                                                                                        <span className="material-symbols-outlined text-[18px]">stop_circle</span>
                                                                                        <span>Dừng</span>
                                                                                    </button>
                                                                                </>
                                                                            ) : selectedGroups.size === 0 ? (
                                                                                <button
                                                                                    type="button"
                                                                                    onClick={() => setMobilePostTab('groups')}
                                                                                    className="w-full min-h-[48px] px-4 rounded-xl bg-primary hover:bg-primary-hover text-white font-bold text-sm flex items-center justify-center gap-2 shadow-lg active:scale-[0.98] transition-all"
                                                                                >
                                                                                    <span className="material-symbols-outlined text-[19px]">groups</span>
                                                                                    <span>Chọn nhóm để đăng ({groups.length})</span>
                                                                                </button>
                                                                            ) : (
                                                                                <>
                                                                                    <button
                                                                                        type="button"
                                                                                        onClick={() => setMobilePostTab('groups')}
                                                                                        className="min-h-[48px] px-3.5 rounded-xl bg-white dark:bg-slate-800 border border-border-light dark:border-slate-700 text-text-main dark:text-gray-200 font-bold text-xs flex items-center justify-center gap-1.5 active:scale-[0.98] transition-all whitespace-nowrap"
                                                                                    >
                                                                                        <span className="material-symbols-outlined text-[18px] text-primary">groups</span>
                                                                                        <span className="tabular-nums">{selectedGroups.size} nhóm</span>
                                                                                    </button>
                                                                                    <button
                                                                                        type="button"
                                                                                        onClick={handleStartPost}
                                                                                        className="flex-1 min-h-[48px] px-4 rounded-xl bg-primary hover:bg-primary-hover text-white font-bold text-sm flex items-center justify-center gap-2 shadow-lg active:scale-[0.98] transition-all"
                                                                                    >
                                                                                        <span>{t('start_post')}</span>
                                                                                        <span className="material-symbols-outlined text-[18px]">send</span>
                                                                                    </button>
                                                                                </>
                                                                            )}
                                                                        </div>
                                                                    </div>

                                                                    <div className={mobilePostTab === 'progress' ? 'block' : 'hidden lg:block'}>
                                                                        <ProgressLog
                                                                            logs={logs}
                                                                            progress={progress}
                                                                            t={t}
                                                                            isPosting={isPosting}
                                                                            postingCountdown={postingCountdown}
                                                                            onStopPost={handleStopPost}
                                                                            successItems={successItems}
                                                                            isCheckingStatus={isCheckingStatus}
                                                                            checkProgress={checkProgress}
                                                                            onCheckAllStatus={() => handleCheckPostStatuses(null)}
                                                                            onCheckSingleStatus={(id) => handleCheckPostStatuses([id])}
                                                                            onStopCheckStatus={handleStopCheckStatus}
                                                                            onClearSuccessItems={handleClearSuccessItems}
                                                                            collections={collections}
                                                                            onSaveLiveGroupsCollection={handleSaveLiveGroupsCollection}
                                                                            noTopMargin={true}
                                                                        />
                                                                    </div>
                                                                </div>
                                                                <div className={`${mobilePostTab === 'groups' ? 'block' : 'hidden lg:block'} lg:col-span-4 w-full min-w-0 lg:sticky lg:top-20 lg:self-start`}>
                                                                    <GroupsPanel
                                                                        fbUser={fbUser}
                                                                        selectedPage={selectedPage}
                                                                        groups={groups}
                                                                        selectedGroups={selectedGroups}
                                                                        onToggleGroup={(id) => {
                                                                            const newSet = new Set(selectedGroups);
                                                                            newSet.has(id) ? newSet.delete(id) : newSet.add(id);
                                                                            setSelectedGroups(newSet);
                                                                        }}
                                                                        setSelectedGroups={setSelectedGroups}
                                                                        onScan={handleScan}
                                                                        onStopScan={handleStopScan}
                                                                        onStartPost={handleStartPost}
                                                                        onStopPost={handleStopPost}
                                                                        isPosting={isPosting}
                                                                        extensionStatus={extensionStatus}
                                                                        onLoadDemoGroups={handleLoadDemoGroups}
                                                                        t={t}
                                                                        showToast={showToast}
                                                                        isScanningGroups={isScanningGroups}
                                                                        collections={collections}
                                                                        setCollections={setCollections}
                                                                    />
                                                                </div>
                                                            </div>
                                                        </>
                                                    )
                                                )}

                                                {/* SHARE PAGE */}
                                                {activePage === 'share' && (
                                                    !isFullySetup ? (
                                                        <SetupWizard
                                                            t={t}
                                                            extensionStatus={extensionStatus}
                                                            googleUser={googleUser}
                                                            onGoogleLogin={handleGoogleLogin}
                                                            subscription={subscription}
                                                            fbUser={fbUser}
                                                            onFBConnect={() => window.postMessage({ type: 'OPEN_FACEBOOK' }, '*')}
                                                            groups={groups}
                                                            onScanGroups={handleScan}
                                                            isScanningGroups={isScanningGroups}
                                                            setActivePage={setActivePage}
                                                            onEnterPreview={handleEnterPreviewMode}
                                                        />
                                                    ) : (
                                                        <SharePage
                                                            fbUser={fbUser}
                                                            t={t}
                                                            fbPages={fbPages}
                                                            selectedPage={selectedPage}
                                                            setSelectedPage={setSelectedPage}
                                                            pageUrl={pageUrl}
                                                            setPageUrl={setPageUrl}
                                                            pagePosts={pagePosts}
                                                            selectedPosts={selectedPosts}
                                                            onTogglePost={(id) => {
                                                                const newSet = new Set(selectedPosts);
                                                                newSet.has(id) ? newSet.delete(id) : newSet.add(id);
                                                                setSelectedPosts(newSet);
                                                            }}
                                                            onToggleAllPosts={() => {
                                                                if (selectedPosts.size === pagePosts.length) {
                                                                    setSelectedPosts(new Set());
                                                                } else {
                                                                    setSelectedPosts(new Set(pagePosts.map(p => p.id)));
                                                                }
                                                            }}
                                                            groups={groups}
                                                            selectedGroups={selectedGroups}
                                                            onToggleGroup={(id) => {
                                                                const newSet = new Set(selectedGroups);
                                                                newSet.has(id) ? newSet.delete(id) : newSet.add(id);
                                                                setSelectedGroups(newSet);
                                                            }}
                                                            onToggleAll={() => {
                                                                if (selectedGroups.size === groups.length) {
                                                                    setSelectedGroups(new Set());
                                                                } else {
                                                                    setSelectedGroups(new Set(groups.map(g => g.id)));
                                                                }
                                                            }}
                                                            onFetchPages={handleFetchPages}
                                                            onGetCurrentPage={handleGetCurrentPage}
                                                            onAddManualPost={handleAddManualPostUrl}
                                                            onScan={handleScan}
                                                            onStopScan={handleStopScan}
                                                            onScanPagePosts={handleScanPagePosts}
                                                            onSharePosts={handleSharePosts}
                                                            onStopShare={handleStopShare}
                                                            shareCaption={shareCaption}
                                                            setShareCaption={setShareCaption}
                                                            spinEnabled={spinEnabled}
                                                            isFetchingPages={isFetchingPages}
                                                            isScanning={isScanning}
                                                            isSharing={isSharing}
                                                            installedExtVersion={installedExtVersion}
                                                            requiredExtVersion={REQUIRED_EXT_VERSION}
                                                            duplicateExtCount={duplicateExtCount}
                                                            shareCountdown={shareCountdown}
                                                            shareDelayMin={shareDelayMin}
                                                            setShareDelayMin={setShareDelayMin}
                                                            shareDelayMax={shareDelayMax}
                                                            setShareDelayMax={setShareDelayMax}
                                                            logs={logs}
                                                            progress={progress}
                                                            showToast={showToast}
                                                            isScanningGroups={isScanningGroups}
                                                            successItems={successItems}
                                                            isCheckingStatus={isCheckingStatus}
                                                            checkProgress={checkProgress}
                                                            onCheckAllStatus={() => handleCheckPostStatuses(null)}
                                                            onCheckSingleStatus={(id) => handleCheckPostStatuses([id])}
                                                            onStopCheckStatus={handleStopCheckStatus}
                                                            onClearSuccessItems={handleClearSuccessItems}
                                                            collections={collections}
                                                            onSaveLiveGroupsCollection={handleSaveLiveGroupsCollection}
                                                        />
                                                    )
                                                )}

                                                {/* SUBSCRIPTION PAGE */}
                                                {activePage === 'subscription' && (
                                                    <SubscriptionPage
                                                        t={t}
                                                        googleUser={googleUser}
                                                        userRole={userRole}
                                                        subscription={effectiveSubscription}
                                                        onGoogleLogin={handleGoogleLogin}
                                                        onGoogleLogout={handleGoogleLogout}
                                                        onSelectPlan={handleSelectPlan}
                                                        getSubscriptionDaysLeft={getSubscriptionDaysLeft}
                                                        isSubscriptionActive={isSubscriptionActive}
                                                    />
                                                )}
                                                {/* Payment Modal */}
                                                {showPaymentModal && (
                                                    <PaymentModal
                                                        t={t}
                                                        plan={selectedPlan}
                                                        subscription={effectiveSubscription}
                                                        isSubscriptionActive={isSubscriptionActive}
                                                        onConfirm={handleConfirmPayment}
                                                        onClose={() => setShowPaymentModal(false)}
                                                        settings={settings}
                                                    />
                                                )}
                                                <PromptLibraryModal
                                                    isOpen={promptModalState.open}
                                                    onClose={() => setPromptModalState(prev => ({ ...prev, open: false }))}
                                                    savedPrompts={savedPrompts}
                                                    activePromptId={activePromptId}
                                                    defaultPrompt={defaultPrompt}
                                                    initialMode={promptModalState.mode}
                                                    initialTargetId={promptModalState.targetId}
                                                    initialDraftContent={promptModalState.draftContent}
                                                    onSelectPrompt={handleSelectSavedPrompt}
                                                    onSavePrompt={handleSavePrompt}
                                                    onDeletePrompt={handleDeleteSavedPrompt}
                                                    showToast={showToast}
                                                />
                                            </main>
                                        </div>

                                        {/* Fixed Mobile Bottom Navigation Bar */}
                                        <nav aria-label="Điều hướng di động" className="lg:hidden fixed bottom-0 inset-x-0 z-50 bg-white/95 dark:bg-slate-900/95 backdrop-blur-md border-t border-gray-200/90 dark:border-slate-800 shadow-[0_-4px_20px_rgba(0,0,0,0.06)] pb-safe">
                                            <div className="grid grid-cols-3 max-w-lg mx-auto px-1.5 pt-1">
                                                <a href="/" className={`flex flex-col items-center justify-center gap-0.5 min-h-[50px] rounded-xl text-[11px] font-semibold transition-all ${activePage === 'post' ? 'text-primary bg-primary/10 dark:bg-primary/20' : 'text-gray-500 dark:text-gray-400'}`}>
                                                    <span className="material-symbols-outlined text-[21px]" style={activePage === 'post' ? { fontVariationSettings: '"FILL" 1' } : undefined}>edit_note</span>
                                                    <span className="truncate max-w-full px-1 leading-tight">{t('nav_post')}</span>
                                                </a>
                                                <a href="/share" className={`flex flex-col items-center justify-center gap-0.5 min-h-[50px] rounded-xl text-[11px] font-semibold transition-all ${activePage === 'share' ? 'text-purple-600 dark:text-purple-400 bg-purple-500/10' : 'text-gray-500 dark:text-gray-400'}`}>
                                                    <span className="material-symbols-outlined text-[21px]" style={activePage === 'share' ? { fontVariationSettings: '"FILL" 1' } : undefined}>share</span>
                                                    <span className="truncate max-w-full px-1 leading-tight">{t('nav_share')}</span>
                                                </a>
                                                <a href="/pricing" className={`flex flex-col items-center justify-center gap-0.5 min-h-[50px] rounded-xl text-[11px] font-semibold transition-all ${activePage === 'subscription' ? 'text-amber-600 dark:text-amber-400 bg-amber-500/10' : 'text-gray-500 dark:text-gray-400'}`}>
                                                    <span className="material-symbols-outlined text-[21px]" style={activePage === 'subscription' ? { fontVariationSettings: '"FILL" 1' } : undefined}>workspace_premium</span>
                                                    <span className="truncate max-w-full px-1 leading-tight">{t('nav_subscription')}</span>
                                                </a>
                                            </div>
                                        </nav>
                                    </>
                                )}
                                <ToastContainer toasts={toasts} removeToast={removeToast} />
                            </div>
                        </AppContext.Provider>
                    </LanguageContext.Provider>
                </ThemeContext.Provider>
            );
        }

        // ========================================
        // Components
        // ========================================

        function Header({ extensionStatus, fbUser, setFbUser, googleUser, onGoogleLogin, onGoogleLogout, subscription, userRole, setActivePage, getSubscriptionTimeLeft, sidebarCollapsed, settings = {} }) {
            const { theme, setTheme } = useContext(ThemeContext);
            const { lang, setLang, t } = useContext(LanguageContext);
            const { showToast } = useContext(AppContext);
            const [showUserDropdown, setShowUserDropdown] = useState(false);
            const dropdownRef = useRef(null);

            useEffect(() => {
                function handleClickOutside(event) {
                    if (dropdownRef.current && !dropdownRef.current.contains(event.target)) {
                        setShowUserDropdown(false);
                    }
                }
                document.addEventListener("mousedown", handleClickOutside);
                return () => {
                    document.removeEventListener("mousedown", handleClickOutside);
                };
            }, [dropdownRef]);

            const isAdminLifetime = userRole === 'admin';
            const isSubscriptionActive = () => {
                if (isAdminLifetime) return true;
                if (subscription.plan === 'free') return true;
                if (subscription.status === 'expired') return false;
                if (!subscription.expiresAt) return false;
                return new Date(subscription.expiresAt) > new Date();
            };

            return (
                <header className={`sticky top-0 z-50 bg-white/95 dark:bg-slate-900/95 backdrop-blur-sm border-b border-border-light shadow-sm transition-all duration-300 ${sidebarCollapsed ? 'lg:pl-14' : 'lg:pl-52'}`}>
                    <div className="px-3 sm:px-6 lg:px-8">
                        <div className="flex justify-between h-[52px] sm:h-16 items-center gap-2">
                            {/* Left Side: Mobile Brand Mark */}
                            <a href="/" className="flex lg:hidden items-center gap-2 min-w-0">
                                <div className="w-8 h-8 rounded-xl bg-primary/10 flex items-center justify-center flex-shrink-0 overflow-hidden">
                                    {settings.logoUrl ? (
                                        <img src={settings.logoUrl} className="w-full h-full object-cover" alt="Logo" />
                                    ) : (
                                        <span className="material-symbols-outlined text-primary text-[19px]">rocket_launch</span>
                                    )}
                                </div>
                                <span className="font-bold text-text-main dark:text-white text-sm truncate max-w-[130px] sm:max-w-[180px]">{settings.appName || 'AutoPost Pro'}</span>
                            </a>
                            <div className="hidden lg:flex items-center gap-2"></div>

                            <div className="flex items-center gap-1.5 sm:gap-3 flex-shrink-0">
                                {/* Plan Badge & Real-time Countdown */}
                                {googleUser && (
                                    <div className="flex items-center gap-1.5 sm:gap-2">
                                        <a href="/pricing" className={`flex items-center gap-1 px-2 sm:px-2.5 py-1 rounded-full text-[10px] font-extrabold uppercase tracking-wider shadow-sm transition-all duration-300 whitespace-nowrap ${
                                            (isAdminLifetime || subscription.plan === 'pro')
                                                ? 'bg-amber-500/10 text-amber-700 dark:text-amber-400 border border-amber-500/20' 
                                                : subscription.plan === 'enterprise' 
                                                    ? 'bg-purple-500/10 text-purple-700 dark:text-purple-400 border border-purple-500/20' 
                                                    : 'bg-slate-100 text-slate-600 dark:bg-slate-800 dark:text-slate-400 border border-slate-200 dark:border-slate-700'
                                        }`}>
                                            <span className="material-symbols-outlined text-[13px]" style={{fontVariationSettings: '"FILL" 1'}}>workspace_premium</span>
                                            <span>{isAdminLifetime ? 'PRO' : (subscription.plan || 'free').toUpperCase()}</span>
                                            {isAdminLifetime && (
                                                <span className="sm:hidden inline-flex items-center text-emerald-600 dark:text-emerald-400 ml-0.5">· ∞</span>
                                            )}
                                        </a>

                                        {(isAdminLifetime || subscription.plan !== 'free') && (
                                            <div className={`${isAdminLifetime ? 'hidden sm:flex' : 'flex'} text-[10px] sm:text-[11px] font-semibold items-center gap-1 bg-slate-50 dark:bg-slate-800/40 px-2 sm:px-2.5 py-1 rounded-full border border-slate-200/50 dark:border-slate-700/50 text-slate-500 dark:text-slate-400 whitespace-nowrap`}>
                                                <span className={`material-symbols-outlined text-[12px] ${isAdminLifetime ? 'text-emerald-600 dark:text-emerald-400' : isSubscriptionActive() ? 'text-primary' : 'text-rose-500'}`}>
                                                    {isAdminLifetime ? 'all_inclusive' : isSubscriptionActive() ? 'schedule' : 'error'}
                                                </span>
                                                {!isAdminLifetime && (
                                                    <span className="hidden sm:inline">{isSubscriptionActive() ? 'Còn: ' : 'Trạng thái: '}</span>
                                                )}
                                                <strong className={isAdminLifetime ? 'text-emerald-700 dark:text-emerald-400' : isSubscriptionActive() ? 'text-slate-700 dark:text-slate-200' : 'text-rose-600 dark:text-rose-400 font-black'}>
                                                    {isAdminLifetime ? 'Vĩnh viễn' : getSubscriptionTimeLeft().text}
                                                </strong>
                                            </div>
                                        )}
                                    </div>
                                )}

                                {/* Dark Mode Toggle */}
                                <button
                                    type="button"
                                    onClick={() => setTheme(theme === 'light' ? 'dark' : 'light')}
                                    aria-label={theme === 'dark' ? 'Chuyển sang giao diện sáng' : 'Chuyển sang giao diện tối'}
                                    title={theme === 'dark' ? 'Giao diện sáng' : 'Giao diện tối'}
                                    className="sm:hidden w-8 h-8 rounded-full flex items-center justify-center bg-slate-100 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-amber-500 dark:text-blue-400 hover:bg-slate-200 dark:hover:bg-slate-700 transition-colors flex-shrink-0"
                                >
                                    <span className="material-symbols-outlined text-[18px]">
                                        {theme === 'dark' ? 'light_mode' : 'dark_mode'}
                                    </span>
                                </button>
                                <button
                                    type="button"
                                    role="switch"
                                    aria-checked={theme === 'dark'}
                                    aria-label="Chuyển đổi giao diện sáng / tối"
                                    onClick={() => setTheme(theme === 'light' ? 'dark' : 'light')}
                                    className={`hidden sm:inline-flex relative w-14 h-7 rounded-full items-center justify-between px-1.5 transition-colors duration-200 flex-shrink-0 overflow-hidden ${theme === 'dark' ? 'bg-primary' : 'bg-gray-200 dark:bg-slate-700'}`}
                                >
                                    <span className="material-symbols-outlined text-[14px] text-amber-500 z-0 select-none">light_mode</span>
                                    <span className="material-symbols-outlined text-[14px] text-white z-0 select-none">dark_mode</span>
                                    <span
                                        className="absolute top-[2px] left-[2px] w-6 h-6 rounded-full bg-white shadow-sm transition-transform duration-200 z-10"
                                        style={{
                                            WebkitTransform: theme === 'dark' ? 'translateX(28px)' : 'translateX(0px)',
                                            transform: theme === 'dark' ? 'translateX(28px)' : 'translateX(0px)',
                                        }}
                                    />
                                </button>
                                
                                {/* Language Switcher */}
                                <div className="hidden sm:flex bg-gray-100 dark:bg-slate-800 rounded-lg p-0.5 border border-gray-200 dark:border-slate-700">
                                    <button onClick={() => setLang('vi')} className={`px-2 py-0.5 text-[10px] font-bold rounded-md transition-all ${lang === 'vi' ? 'bg-white dark:bg-slate-600 shadow-sm text-primary' : 'text-gray-500 dark:text-gray-400'}`}>VI</button>
                                    <button onClick={() => setLang('en')} className={`px-2 py-0.5 text-[10px] font-bold rounded-md transition-all ${lang === 'en' ? 'bg-white dark:bg-slate-600 shadow-sm text-primary' : 'text-gray-500 dark:text-gray-400'}`}>EN</button>
                                </div>

                                {/* Google Login / Avatar Dropdown */}
                                {googleUser ? (
                                    <div className="relative" ref={dropdownRef}>
                                        <button 
                                            onClick={() => setShowUserDropdown(!showUserDropdown)} 
                                            className="flex items-center gap-1 sm:gap-2 bg-slate-50 dark:bg-slate-800/60 hover:bg-slate-100 dark:hover:bg-slate-800 px-1.5 sm:px-3 py-1 sm:py-1.5 rounded-full border border-slate-200 dark:border-slate-700 transition-all focus:outline-none"
                                        >
                                            {(googleUser.picture || googleUser.photoURL) ? (
                                                <img src={googleUser.picture || googleUser.photoURL} className="w-6 h-6 rounded-full border border-white dark:border-slate-850 object-cover" alt="Avatar" />
                                            ) : (
                                                <div className="w-6 h-6 rounded-full bg-gradient-to-tr from-primary to-indigo-600 text-white text-[11px] font-bold flex items-center justify-center flex-shrink-0 border border-white dark:border-slate-700">
                                                    {(googleUser.name || googleUser.displayName || googleUser.email || 'U').charAt(0).toUpperCase()}
                                                </div>
                                            )}
                                            <span className="text-xs font-bold text-slate-750 dark:text-slate-200 hidden md:block">{googleUser.name || googleUser.displayName || googleUser.email}</span>
                                            <span className="material-symbols-outlined text-[16px] text-slate-400 dark:text-slate-500 transition-transform duration-200" style={{ transform: showUserDropdown ? 'rotate(180deg)' : 'none' }}>
                                                keyboard_arrow_down
                                            </span>
                                        </button>

                                        {showUserDropdown && (
                                            <div className="absolute right-0 mt-2 w-56 max-w-[calc(100vw-1.5rem)] bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl shadow-xl py-2 z-50 animate-slide-in">
                                                <div className="px-4 py-2 border-b border-slate-150 dark:border-slate-800">
                                                    <p className="text-[9px] text-slate-400 dark:text-slate-500 uppercase tracking-widest font-black">Tài khoản</p>
                                                    <p className="text-xs font-bold text-slate-800 dark:text-slate-100 truncate mt-0.5">{googleUser.email}</p>
                                                </div>

                                                {/* Mobile Language Switcher inside menu */}
                                                <div className="sm:hidden flex items-center justify-between px-4 py-2 border-b border-slate-100 dark:border-slate-800">
                                                    <span className="text-xs font-semibold text-slate-500">Ngôn ngữ</span>
                                                    <div className="flex bg-gray-100 dark:bg-slate-800 rounded-lg p-0.5 border border-gray-200 dark:border-slate-700">
                                                        <button onClick={() => setLang('vi')} className={`px-2.5 py-1 text-[11px] font-bold rounded-md transition-all ${lang === 'vi' ? 'bg-white dark:bg-slate-600 shadow-sm text-primary' : 'text-gray-500 dark:text-gray-400'}`}>VI</button>
                                                        <button onClick={() => setLang('en')} className={`px-2.5 py-1 text-[11px] font-bold rounded-md transition-all ${lang === 'en' ? 'bg-white dark:bg-slate-600 shadow-sm text-primary' : 'text-gray-500 dark:text-gray-400'}`}>EN</button>
                                                    </div>
                                                </div>

                                                <a 
                                                    href="/pricing"
                                                    onClick={() => setShowUserDropdown(false)}
                                                    className="w-full flex items-center gap-2 px-4 py-3 text-xs text-slate-700 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800 text-left font-bold transition-all"
                                                >
                                                    <span className="material-symbols-outlined text-base text-slate-400">settings</span>
                                                    Cài đặt tài khoản
                                                </a>

                                                <button
                                                    type="button"
                                                    onClick={async () => {
                                                        setShowUserDropdown(false);
                                                        try {
                                                            const { filename, kb } = await downloadExtensionZip('4.3');
                                                            showToast(`Đã tải ${filename} (${kb} KB)! Hãy gỡ bản cũ trong chrome://extensions rồi nạp thư mục fb-tool-ext-v4.3.`, 'success');
                                                        } catch (e) {
                                                            showToast(e?.message || 'Lỗi tải Extension v4.3', 'error');
                                                        }
                                                    }}
                                                    className="w-full flex items-center gap-2 px-4 py-2.5 text-xs text-primary hover:bg-primary/5 text-left font-bold transition-all"
                                                >
                                                    <span className="material-symbols-outlined text-base text-primary">extension</span>
                                                    Tải Extension v4.3 (.zip)
                                                </button>

                                                <button 
                                                    onClick={() => { onGoogleLogout(); setShowUserDropdown(false); }} 
                                                    className="w-full flex items-center gap-2 px-4 py-2.5 text-xs text-rose-600 dark:text-rose-400 hover:bg-rose-50/50 dark:hover:bg-rose-950/20 text-left font-bold transition-all border-t border-slate-100 dark:border-slate-800"
                                                >
                                                    <span className="material-symbols-outlined text-base text-rose-500">logout</span>
                                                    Đăng xuất
                                                </button>
                                            </div>
                                        )}
                                    </div>
                                ) : (
                                    <button onClick={onGoogleLogin} className="flex items-center gap-2 text-text-secondary hover:text-primary transition-colors px-2">
                                        <span className="material-symbols-outlined text-xl">account_circle</span>
                                        <span className="text-xs font-bold hidden md:block">{t('sub_login_google')}</span>
                                    </button>
                                )}

                            </div>
                        </div>
                    </div>
                </header>
            );
        }


        function ContentEditor({ content, onContentChange, onFormatContent, images, onImagesChange, imagesPerPost = 0, setImagesPerPost, shuffleImages = true, setShuffleImages, onRerollImages, onTestAI, spinEnabled, setSpinEnabled, isRewriting, t, fbUser, groups = [], selectedGroups = new Set(), groupVariations = {}, onRegenerateVariations, onRegenerateSingleGroup, isGeneratingVariations = false, writingStyle = 'auto', setWritingStyle, savedPrompts = [], activePromptId = 'default', onSelectPrompt, onOpenPromptModal, selectedPage, setSelectedPage, fbPages = [], onFetchPages, isFetchingPages = false }) {
            const { showToast } = useContext(AppContext);
            const fileInputRef = useRef(null);
            const [showPreview, setShowPreview] = useState(false);
            const [expandedPreviews, setExpandedPreviews] = useState({});
            const [countDraft, setCountDraft] = useState(null);

            const totalImages = images.length;
            const effectiveImagesPerPost = getEffectiveImageCount(totalImages, imagesPerPost);
            const isAllImagesSelected = totalImages === 0 || imagesPerPost <= 0 || imagesPerPost >= totalImages;
            const handleStepImagesPerPost = (delta) => {
                if (!setImagesPerPost || totalImages <= 0) return;
                setCountDraft(null);
                const current = effectiveImagesPerPost;
                const next = Math.max(1, Math.min(totalImages, current + delta));
                setImagesPerPost(next >= totalImages ? 0 : next);
            };
            const handleDirectImageCountInput = (rawValue) => {
                if (!setImagesPerPost || totalImages <= 0) return;
                const digitsOnly = String(rawValue || '').replace(/\D/g, '').slice(0, 3);
                setCountDraft(digitsOnly);
                if (!digitsOnly) return;
                const parsed = parseInt(digitsOnly, 10);
                if (!Number.isFinite(parsed) || parsed < 1) return;
                setImagesPerPost(parsed >= totalImages ? 0 : parsed);
            };
            const imageRuleSummaryText = (() => {
                if (totalImages === 0) return '';
                if (shuffleImages) {
                    if (effectiveImagesPerPost < totalImages) {
                        return `Ngẫu nhiên ${effectiveImagesPerPost}/${totalImages} ảnh · Đảo thứ tự độc lập mỗi bài`;
                    }
                    return `Dùng đủ ${totalImages} ảnh · Đảo thứ tự ngẫu nhiên mỗi bài`;
                }
                if (effectiveImagesPerPost < totalImages) {
                    const sampleCount = Math.min(3, Math.max(2, Math.ceil(totalImages / effectiveImagesPerPost)));
                    const samples = [];
                    for (let idx = 0; idx < sampleCount; idx++) {
                        samples.push(`Bài ${idx + 1} (${formatRotationRange(totalImages, idx, effectiveImagesPerPost)})`);
                    }
                    return `Chia xoay vòng: ${samples.join(' · ')}`;
                }
                return `Giữ nguyên thứ tự ${totalImages} ảnh cho mọi bài`;
            })();

            const handlePaste = (e) => {
                const items = (e.clipboardData || e.originalEvent?.clipboardData)?.items;
                if (!items) return;
                
                let imagePasted = false;
                for (let i = 0; i < items.length; i++) {
                    if (items[i].type.indexOf('image') !== -1) {
                        const file = items[i].getAsFile();
                        if (file) {
                            imagePasted = true;
                            const reader = new FileReader();
                            reader.onload = (ev) => {
                                onImagesChange(prev => [
                                    ...prev,
                                    {
                                        id: Date.now() + '_' + Math.random().toString(36).substring(2, 9),
                                        data: ev.target.result
                                    }
                                ]);
                                showToast('📸 Đã dán ảnh thành công!', 'success');
                            };
                            reader.readAsDataURL(file);
                        }
                    }
                }
                
                if (imagePasted) {
                    e.preventDefault();
                }
            };

            // Reusable helper to determine poster name, avatar, and background style for Facebook previews
            const getPosterInfo = () => {
                const resolved = resolveActiveIdentity(fbUser, selectedPage);
                return {
                    name: resolved.name,
                    avatar: resolved.avatar,
                    initial: resolved.name ? resolved.name.charAt(0).toUpperCase() : (resolved.isPage ? 'P' : 'F'),
                    isPage: resolved.isPage
                };
            };

            // Realistic Facebook Image Layout Grid helper
            const renderFacebookImages = (imagesList) => {
                if (!imagesList || imagesList.length === 0) return null;
                const count = imagesList.length;

                if (count === 1) {
                    return (
                        <div className="px-3 pb-2">
                            <div className="rounded-lg overflow-hidden border border-gray-100 dark:border-slate-800/50 aspect-video">
                                <img src={imagesList[0].data} className="w-full h-full object-cover" />
                            </div>
                        </div>
                    );
                }

                if (count === 2) {
                    return (
                        <div className="grid grid-cols-2 gap-0.5 px-3 pb-2">
                            {imagesList.slice(0, 2).map((img, idx) => (
                                <div key={img.id} className="aspect-square overflow-hidden rounded-sm">
                                    <img src={img.data} className="w-full h-full object-cover" />
                                </div>
                            ))}
                        </div>
                    );
                }

                if (count === 3) {
                    return (
                        <div className="grid grid-cols-12 gap-0.5 px-3 pb-2">
                            <div className="col-span-8 aspect-square rounded-l-sm overflow-hidden">
                                <img src={imagesList[0].data} className="w-full h-full object-cover" />
                            </div>
                            <div className="col-span-4 grid grid-rows-2 gap-0.5">
                                {imagesList.slice(1, 3).map(img => (
                                    <div key={img.id} className="aspect-square overflow-hidden rounded-r-sm">
                                        <img src={img.data} className="w-full h-full object-cover" />
                                    </div>
                                ))}
                            </div>
                        </div>
                    );
                }

                // 4 or more images -> 2x2 grid
                return (
                    <div className="grid grid-cols-2 gap-0.5 px-3 pb-2">
                        {imagesList.slice(0, 4).map((img, idx) => (
                            <div key={img.id} className="relative aspect-square overflow-hidden rounded-sm">
                                <img src={img.data} className="w-full h-full object-cover" />
                                {idx === 3 && count > 4 && (
                                    <div className="absolute inset-0 bg-black/60 flex items-center justify-center text-white text-[13px] font-bold">
                                        +{count - 3}
                                    </div>
                                )}
                            </div>
                        ))}
                    </div>
                );
            };

            return (
                <div onPaste={handlePaste} className="bg-card-light dark:bg-slate-800 rounded-2xl sm:rounded-3xl shadow-card ring-1 ring-border-light/50 overflow-hidden group hover:shadow-soft transition-shadow duration-300">
                    <div className="px-3.5 sm:px-6 py-3 sm:py-4 border-b border-border-light flex items-center justify-between gap-2.5 bg-gray-50/30 dark:bg-slate-800/50">
                        <div className="flex items-center gap-2.5 sm:gap-3 min-w-0">
                            <div className="p-1.5 bg-blue-50 dark:bg-blue-900/30 rounded-md text-primary flex-shrink-0">
                                <span className="material-symbols-outlined text-[20px]">edit_note</span>
                            </div>
                            <div className="min-w-0">
                                <h2 className="font-semibold text-sm sm:text-base text-text-main dark:text-white leading-tight truncate">{t('editor_title')}</h2>
                                <p className="text-[11px] sm:text-xs text-text-secondary mt-0.5 truncate">Nội dung bài viết chính</p>
                            </div>
                        </div>
                        <div className="flex items-center justify-end gap-1.5 sm:gap-2 flex-shrink-0">
                            <button
                                onClick={() => setShowPreview(!showPreview)}
                                className={`flex items-center justify-center gap-1.5 px-3 py-2 sm:py-1.5 min-h-[38px] sm:min-h-0 text-xs font-semibold rounded-lg whitespace-nowrap transition-all ${showPreview ? 'bg-primary text-white shadow-sm' : 'bg-gray-100 dark:bg-slate-700 text-text-secondary hover:bg-gray-200 dark:hover:bg-slate-600'}`}
                            >
                                <span className="material-symbols-outlined text-[16px]">{showPreview ? 'visibility_off' : 'visibility'}</span>
                                <span>{showPreview ? 'Ẩn' : 'Xem trước'}</span>
                            </button>
                            <span className="text-[11px] sm:text-xs font-mono font-medium text-text-secondary bg-gray-100 dark:bg-slate-700 px-2 sm:px-2.5 py-1.5 sm:py-1 rounded-md border border-gray-200 dark:border-slate-600 whitespace-nowrap tabular-nums">{content.length} ký tự</span>
                        </div>
                    </div>
                    <div className="p-3.5 sm:p-6">
                        {/* Selector: Post identity (Cá nhân / Page) */}
                        {fbUser && (() => {
                            const personal = resolvePersonalDisplay(fbUser);
                            const activePageFromCookie = (fbUser.isPageProfile && fbUser.actingPageId)
                                ? {
                                    id: String(fbUser.actingPageId),
                                    name: cleanFbDisplayName(fbUser.actingPageName || fbUser.userName || fbUser.name) || `Trang #${fbUser.actingPageId}`,
                                    image: fbUser.actingPageAvatar || fbUser.userAvatar || null,
                                    url: `https://www.facebook.com/profile.php?id=${fbUser.actingPageId}`
                                }
                                : null;
                            const displayPages = activePageFromCookie
                                ? mergeFbPagesLists(fbPages, [activePageFromCookie], fbUser)
                                : mergeFbPagesLists(fbPages, [], fbUser);
                            const matchedSelectedPage = selectedPage
                                ? (displayPages.find(p => String(p.id) === String(selectedPage.id) || cleanFbDisplayName(p.name).toLowerCase() === cleanFbDisplayName(selectedPage.name).toLowerCase()) || selectedPage)
                                : null;
                            const isPersonalSelected = !matchedSelectedPage;
                            const personalLabel = personal.hasRealName ? `${personal.name} (Cá nhân)` : 'Tài khoản cá nhân';

                            return (
                            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 mb-4 p-3 bg-blue-50/20 dark:bg-slate-900/30 rounded-2xl border border-blue-100/50 dark:border-slate-700/50 text-xs">
                                <div className="flex items-center gap-2 text-text-secondary font-semibold">
                                    <span className="material-symbols-outlined text-[16px] text-primary">account_circle</span>
                                    <span>Đăng với tư cách:</span>
                                </div>
                                <div className="flex flex-wrap items-center gap-2">
                                    {/* Personal Profile Option */}
                                    <button
                                        type="button"
                                        onClick={() => setSelectedPage(null)}
                                        className={`flex items-center gap-2 px-3 py-1.5 min-h-[38px] sm:min-h-0 rounded-xl border text-[11px] font-semibold transition-all ${isPersonalSelected ? 'bg-primary/10 text-primary border-primary/20 shadow-sm' : 'bg-white dark:bg-slate-900 text-text-secondary border-gray-200 dark:border-slate-700 hover:bg-gray-50 dark:hover:bg-slate-800'}`}
                                    >
                                        {personal.avatar ? (
                                            <div className="w-5 h-5 rounded-full overflow-hidden bg-blue-500 bg-cover bg-center flex-shrink-0" style={{ backgroundImage: `url(${personal.avatar})` }} />
                                        ) : (
                                            <div className="w-5 h-5 rounded-full bg-gradient-to-tr from-blue-500 to-indigo-600 text-white text-[10px] font-bold flex items-center justify-center flex-shrink-0">
                                                {personal.name.charAt(0).toUpperCase()}
                                            </div>
                                        )}
                                        <span className="truncate max-w-[190px] sm:max-w-[240px]">{personalLabel}</span>
                                    </button>

                                    {/* Pages Dropdown */}
                                    {displayPages.length > 0 && (
                                        <div className="relative flex items-center">
                                            {matchedSelectedPage && (matchedSelectedPage.image || matchedSelectedPage.picture) ? (
                                                <div
                                                    className="w-5 h-5 rounded-full bg-purple-500 bg-cover bg-center absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none"
                                                    style={{ backgroundImage: `url(${matchedSelectedPage.image || matchedSelectedPage.picture})` }}
                                                />
                                            ) : (
                                                <span className="material-symbols-outlined absolute left-2.5 top-1/2 -translate-y-1/2 text-[15px] text-purple-500 pointer-events-none">flag</span>
                                            )}
                                            <select
                                                value={matchedSelectedPage ? String(matchedSelectedPage.id) : ''}
                                                onChange={(e) => {
                                                    const pageId = e.target.value;
                                                    if (!pageId) {
                                                        setSelectedPage(null);
                                                    } else {
                                                        const page = displayPages.find(p => String(p.id) === String(pageId));
                                                        setSelectedPage(page || null);
                                                    }
                                                }}
                                                className={`pl-9 pr-7 py-1.5 min-h-[38px] sm:min-h-0 max-w-[220px] sm:max-w-[260px] rounded-xl border text-[11px] font-semibold transition-all outline-none cursor-pointer appearance-none truncate ${matchedSelectedPage ? 'bg-purple-500/10 text-purple-600 dark:text-purple-400 border-purple-500/30 shadow-sm' : 'bg-white dark:bg-slate-900 text-text-secondary border-gray-200 dark:border-slate-700 hover:bg-gray-50 dark:hover:bg-slate-800'}`}
                                            >
                                                <option value="">-- Chọn Trang/Page --</option>
                                                {displayPages.map(p => (
                                                    <option key={p.id} value={p.id}>{p.name} (Trang)</option>
                                                ))}
                                            </select>
                                            <span className="material-symbols-outlined absolute right-2 top-1/2 -translate-y-1/2 text-[15px] text-text-tertiary pointer-events-none">arrow_drop_down</span>
                                        </div>
                                    )}

                                    {/* Sync real personal name & managed Pages directly from Post page */}
                                    {onFetchPages && (
                                        <button
                                            type="button"
                                            disabled={isFetchingPages}
                                            onClick={onFetchPages}
                                            className="inline-flex items-center gap-1 px-2.5 py-1.5 min-h-[38px] sm:min-h-0 rounded-xl border border-gray-200 dark:border-slate-700 bg-white dark:bg-slate-900 hover:bg-gray-50 dark:hover:bg-slate-800 text-[11px] font-semibold text-text-secondary hover:text-primary transition-colors disabled:opacity-50 whitespace-nowrap"
                                            title="Cập nhật tên tài khoản cá nhân và danh sách Trang/Page từ Facebook"
                                        >
                                            <span className={`material-symbols-outlined text-[14px] ${isFetchingPages ? 'animate-spin' : ''}`}>sync</span>
                                            <span>{isFetchingPages ? 'Đang tải...' : (displayPages.length > 0 ? 'Làm mới' : 'Tải Page')}</span>
                                        </button>
                                    )}
                                </div>
                            </div>
                            );
                        })()}
                        <div className="flex flex-wrap items-center justify-between gap-2 p-1.5 bg-gray-50 dark:bg-slate-900/50 rounded-xl border border-border-light mb-3 shadow-sm">
                            {onFormatContent && (
                                <button
                                    type="button"
                                    onClick={onFormatContent}
                                    disabled={!content || !content.trim() || isRewriting}
                                    className="inline-flex items-center gap-1.5 min-h-[38px] px-3 py-1.5 rounded-lg bg-primary/10 hover:bg-primary/20 text-primary text-xs font-bold transition-all disabled:opacity-40 whitespace-nowrap"
                                    title="Tự động tách dòng theo emoji, ngăn đoạn rõ ràng & tách cụm hashtag"
                                >
                                    <span className="material-symbols-outlined text-[16px]">auto_fix_high</span>
                                    <span>Tối ưu xuống dòng</span>
                                </button>
                            )}
                            {content && content.trim() && !isRewriting && (
                                <button
                                    type="button"
                                    onClick={() => onContentChange('')}
                                    className="inline-flex items-center gap-1 min-h-[38px] px-2.5 py-1.5 rounded-lg text-xs font-semibold text-text-secondary hover:text-rose-600 hover:bg-rose-50 dark:hover:bg-rose-950/30 transition-colors whitespace-nowrap"
                                    title="Xóa nội dung đang soạn"
                                >
                                    <span className="material-symbols-outlined text-[15px]">delete_outline</span>
                                    <span>Xóa chữ</span>
                                </button>
                            )}
                        </div>
                        <div className={`relative mb-4 sm:mb-5 ${isRewriting ? 'ai-rewriting-border' : ''}`}>
                            {isRewriting && (
                                <>
                                    <div className="absolute top-0 left-0 right-0 z-20 rounded-t-2xl overflow-hidden">
                                        <div className="ai-progress-bar"></div>
                                    </div>
                                    <div className="absolute top-3 right-3 z-30 bg-gradient-to-r from-violet-600 to-purple-600 text-white text-[10px] font-semibold px-3 py-1.5 rounded-full flex items-center gap-1.5 shadow-md">
                                        <span className="material-symbols-outlined text-[14px] animate-spin">auto_awesome</span>
                                        Magic Write...
                                    </div>
                                </>
                            )}
                            <textarea
                                value={content}
                                onChange={(e) => onContentChange(e.target.value)}
                                className={`w-full min-h-[150px] sm:min-h-[180px] p-3.5 sm:p-4 text-[15px] sm:text-sm leading-relaxed border-gray-200 dark:border-slate-600 rounded-2xl focus:ring-2 focus:ring-primary/20 focus:border-primary transition-all resize-y text-text-main dark:text-gray-100 placeholder:text-gray-400 bg-white dark:bg-slate-900 shadow-input dark:shadow-none ${isRewriting ? 'ai-textarea-glow' : ''}`}
                                placeholder={t('campaign_desc')}
                                readOnly={isRewriting}
                            />
                        </div>

                        {/* Facebook Post Previews - Dynamic per selected group */}
                        {showPreview && content.trim() && (() => {
                            const selectedGroupsList = groups.filter(g => selectedGroups.has(g.id));
                            const poster = getPosterInfo();
                            
                            if (selectedGroupsList.length === 0) {
                                const defaultGroupName = (groups && groups.length > 0) ? groups[0].name : "Đố Nhựa dùng một lần...";
                                const defaultGroupInitial = defaultGroupName.charAt(0).toUpperCase();

                                return (
                                    <div className="mb-4 fb-preview-card">
                                        <div className="text-[11px] font-semibold text-text-secondary uppercase tracking-wider mb-2 flex items-center gap-1.5">
                                            <span className="material-symbols-outlined text-[13px]">groups</span>
                                            Xem trước bài đăng trên nhóm đã chọn (0)
                                        </div>
                                        
                                        <div className="bg-white dark:bg-slate-900 rounded-lg border border-gray-200 dark:border-slate-700 shadow-sm overflow-hidden text-[12px] max-w-sm">
                                            <div className="px-3 py-2 flex items-center gap-2 border-b border-gray-50 dark:border-slate-800">
                                                <div 
                                                    className="w-7 h-7 rounded-full overflow-hidden flex-shrink-0 flex items-center justify-center text-white font-bold text-[11px] bg-cover bg-center shadow-sm" 
                                                    style={{ 
                                                        backgroundImage: poster.avatar ? `url(${poster.avatar})` : undefined,
                                                        backgroundColor: poster.isPage ? '#8b5cf6' : '#3b82f6'
                                                    }}
                                                >
                                                    {!poster.avatar && poster.initial}
                                                </div>
                                                <div className="min-w-0 flex-1">
                                                    <div className="flex items-center gap-1 text-[11px]">
                                                        <span className="font-semibold text-text-main dark:text-white truncate max-w-[120px]" title={poster.name}>{poster.name}</span>
                                                        <span className="text-text-tertiary">➔</span>
                                                        <span className="font-semibold text-primary truncate max-w-[120px] hover:underline cursor-pointer" title={defaultGroupName}>{defaultGroupName}</span>
                                                    </div>
                                                    <div className="flex items-center gap-1 text-[9px] text-text-tertiary">Vừa xong · <span className="material-symbols-outlined text-[9px]">public</span></div>
                                                </div>
                                            </div>
                                            <div className="p-3">
                                                <div className="text-text-main dark:text-gray-200 whitespace-pre-wrap leading-snug" style={{ wordBreak: 'break-word' }}>
                                                    {(content.length > 150 ? content.substring(0, 150) + '... Xem thêm' : content).split('\n').map((line, idx, arr) => (
                                                        <React.Fragment key={idx}>
                                                            {line}
                                                            {idx < arr.length - 1 && <br />}
                                                        </React.Fragment>
                                                    ))}
                                                </div>
                                            </div>
                                            {renderFacebookImages(selectImagesForPost(images, 0, imagesPerPost, false))}
                                            {totalImages > 0 && (
                                                <div className="px-3 py-1.5 border-t border-gray-100 dark:border-slate-800 text-[11px] text-text-secondary bg-gray-50/40 dark:bg-slate-900/40 tabular-nums">
                                                    Hiển thị {effectiveImagesPerPost}/{totalImages} ảnh · {shuffleImages ? 'Xáo trộn mỗi bài' : (effectiveImagesPerPost < totalImages ? `Xoay vòng (${formatRotationRange(totalImages, 0, imagesPerPost)})` : 'Giữ nguyên thứ tự')}
                                                </div>
                                            )}
                                            <div className="px-3 py-1.5 border-t border-gray-100 dark:border-slate-700 flex justify-around text-text-tertiary bg-gray-50/50 dark:bg-slate-800/20">
                                                {['thumb_up', 'chat_bubble_outline', 'share'].map(icon => (
                                                    <span key={icon} className="material-symbols-outlined text-[14px]">{icon}</span>
                                                ))}
                                            </div>
                                        </div>
                                    </div>
                                );
                            }

                            const displayLimit = 4;
                            const groupsToShow = selectedGroupsList.slice(0, displayLimit);
                            const remainingCount = selectedGroupsList.length - displayLimit;
                            const aiReadyCount = selectedGroupsList.filter(g => groupVariations[g.id]?.isAiRewritten && groupVariations[g.id]?.sourceContent === content).length;

                            return (
                                <div className="mb-4 fb-preview-card flex flex-col gap-3">
                                    <div className="flex flex-wrap justify-between items-center gap-2 text-[11px] font-semibold text-text-secondary uppercase tracking-wider">
                                        <div className="flex items-center gap-2 flex-wrap">
                                            <span className="inline-flex items-center gap-1.5">
                                                <span className="material-symbols-outlined text-[14px]">groups</span>
                                                Xem trước nhóm đã chọn ({selectedGroupsList.length})
                                            </span>
                                            {spinEnabled && (
                                                <span className="normal-case tracking-normal text-[10px] font-semibold px-2 py-0.5 rounded-md bg-emerald-50 dark:bg-emerald-900/30 text-emerald-700 dark:text-emerald-300 border border-emerald-200/70 dark:border-emerald-800/60">
                                                    {aiReadyCount > 0 ? `Đã tạo ${aiReadyCount}/${selectedGroupsList.length} biến thể AI` : 'Tự tạo biến thể AI riêng khi đăng'}
                                                </span>
                                            )}
                                        </div>
                                        <div className="flex items-center gap-2 flex-wrap">
                                            {totalImages > 1 && shuffleImages && onRerollImages && (
                                                <button
                                                    type="button"
                                                    onClick={onRerollImages}
                                                    className="inline-flex items-center gap-1.5 text-[11px] normal-case tracking-normal font-semibold px-2.5 py-1.5 bg-gray-100 dark:bg-slate-700 hover:bg-gray-200 dark:hover:bg-slate-600 text-text-main dark:text-gray-100 rounded-lg transition-colors whitespace-nowrap"
                                                    title="Đổi lại tổ hợp ảnh ngẫu nhiên cho các nhóm"
                                                >
                                                    <span className="material-symbols-outlined text-[14px]">shuffle</span>
                                                    Đổi tổ hợp ảnh
                                                </button>
                                            )}
                                            {spinEnabled && (
                                                <button 
                                                    type="button"
                                                    disabled={isGeneratingVariations}
                                                    onClick={onRegenerateVariations}
                                                    className="inline-flex items-center gap-1.5 text-[11px] normal-case tracking-normal text-white font-bold px-3 py-1.5 bg-gradient-to-r from-violet-600 to-indigo-600 hover:from-violet-700 hover:to-indigo-700 disabled:opacity-60 rounded-lg shadow-sm transition-all active:scale-95 whitespace-nowrap"
                                                    title="Dùng Gemini AI tạo ngay các biến thể nội dung khác biệt hoàn toàn cho từng nhóm"
                                                >
                                                    <span className={`material-symbols-outlined text-[14px] ${isGeneratingVariations ? 'animate-spin' : ''}`}>
                                                        {isGeneratingVariations ? 'progress_activity' : 'auto_awesome'}
                                                    </span>
                                                    {isGeneratingVariations ? 'Đang tạo biến thể AI...' : 'Tạo biến thể AI chống spam'}
                                                </button>
                                            )}
                                        </div>
                                    </div>
                                    
                                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                                        {groupsToShow.map((g, idx) => {
                                            const variation = groupVariations[g.id] || { content, images, isRewriting: false, isAiRewritten: false, angleLabel: '' };
                                            const isExpanded = Boolean(expandedPreviews[g.id]);
                                            const displayText = isExpanded || variation.content.length <= 280
                                                ? variation.content
                                                : variation.content.substring(0, 280) + '...';
                                            return (
                                                <div key={g.id} className="bg-white dark:bg-slate-900 rounded-xl border border-gray-200 dark:border-slate-700 shadow-sm overflow-hidden text-[12px] transition-all hover:border-primary/40 flex flex-col justify-between relative min-h-[210px]">
                                                    {variation.isRewriting && (
                                                        <div className="absolute inset-0 bg-white/90 dark:bg-slate-900/90 backdrop-blur-[1.5px] z-10 flex flex-col items-center justify-center p-4 text-center">
                                                            <div className="w-9 h-9 rounded-full bg-purple-100 dark:bg-purple-900/40 flex items-center justify-center text-purple-600 mb-2 animate-bounce">
                                                                <span className="material-symbols-outlined text-[18px]">auto_awesome</span>
                                                            </div>
                                                            <div className="text-[11px] font-bold text-purple-600 dark:text-purple-400 animate-pulse">Gemini đang viết biến thể #{idx + 1}...</div>
                                                            <div className="w-20 h-1 bg-gray-100 dark:bg-slate-800 rounded-full mt-2 overflow-hidden">
                                                                <div className="h-full bg-purple-600 animate-pulse rounded-full" style={{ width: '75%' }}></div>
                                                            </div>
                                                        </div>
                                                    )}
                                                    <div>
                                                        <div className="px-3 py-2 flex items-center gap-2 border-b border-gray-100 dark:border-slate-800">
                                                            <div 
                                                                className="w-7 h-7 rounded-full overflow-hidden flex-shrink-0 flex items-center justify-center text-white font-bold text-[11px] bg-cover bg-center shadow-sm" 
                                                                style={{ 
                                                                    backgroundImage: poster.avatar ? `url(${poster.avatar})` : undefined,
                                                                    backgroundColor: poster.isPage ? '#8b5cf6' : '#3b82f6'
                                                                }}
                                                            >
                                                                {!poster.avatar && poster.initial}
                                                            </div>
                                                            <div className="min-w-0 flex-1">
                                                                <div className="flex items-center gap-1 text-[11px]">
                                                                    <span className="font-semibold text-text-main dark:text-white truncate max-w-[90px]" title={poster.name}>{poster.name}</span>
                                                                    <span className="text-text-tertiary">➔</span>
                                                                    <span className="font-semibold text-primary truncate flex-1 hover:underline cursor-pointer" title={g.name}>{g.name}</span>
                                                                </div>
                                                                <div className="flex items-center gap-1.5 text-[10px] text-text-tertiary mt-0.5 flex-wrap tabular-nums">
                                                                    {variation.isAiRewritten ? (
                                                                        <span className="inline-flex items-center gap-1 text-purple-600 dark:text-purple-400 font-semibold truncate">
                                                                            <span className="material-symbols-outlined text-[12px]">verified</span>
                                                                            AI · {variation.angleLabel || `Biến thể #${idx + 1}`}
                                                                        </span>
                                                                    ) : (
                                                                        <span>{spinEnabled ? 'Sẽ tự động viết AI khi đăng' : 'Nội dung gốc'}</span>
                                                                    )}
                                                                    {totalImages > 0 && (
                                                                        <>
                                                                            <span aria-hidden="true">·</span>
                                                                            <span>
                                                                                {(variation.images || []).length}/{totalImages} ảnh
                                                                                {!shuffleImages && effectiveImagesPerPost < totalImages
                                                                                    ? ` (${formatRotationRange(totalImages, idx, imagesPerPost)})`
                                                                                    : ''}
                                                                            </span>
                                                                        </>
                                                                    )}
                                                                </div>
                                                            </div>
                                                            {spinEnabled && onRegenerateSingleGroup && (
                                                                <button
                                                                    type="button"
                                                                    onClick={() => onRegenerateSingleGroup(g.id)}
                                                                    disabled={variation.isRewriting}
                                                                    className="p-1.5 rounded-lg text-text-secondary hover:text-purple-600 hover:bg-purple-50 dark:hover:bg-purple-900/30 transition-colors flex-shrink-0"
                                                                    title="Viết lại biến thể AI khác cho riêng nhóm này"
                                                                >
                                                                    <span className="material-symbols-outlined text-[15px]">refresh</span>
                                                                </button>
                                                            )}
                                                        </div>
                                                        <div className="p-3">
                                                            <div className="text-text-main dark:text-gray-200 whitespace-pre-wrap leading-relaxed text-[12px]" style={{ wordBreak: 'break-word' }}>
                                                                {displayText}
                                                            </div>
                                                            {variation.content.length > 280 && (
                                                                <button
                                                                    type="button"
                                                                    onClick={() => setExpandedPreviews(prev => ({ ...prev, [g.id]: !prev[g.id] }))}
                                                                    className="mt-1.5 text-[11px] font-semibold text-primary hover:underline"
                                                                >
                                                                    {isExpanded ? 'Thu gọn' : 'Xem đầy đủ'}
                                                                </button>
                                                            )}
                                                        </div>
                                                    </div>
                                                    <div>
                                                        {renderFacebookImages(variation.images)}
                                                        <div className="px-3 py-1.5 border-t border-gray-100 dark:border-slate-700 flex justify-around text-text-tertiary bg-gray-50/50 dark:bg-slate-800/20">
                                                            {['thumb_up', 'chat_bubble_outline', 'share'].map(icon => (
                                                                <span key={icon} className="material-symbols-outlined text-[14px]">{icon}</span>
                                                            ))}
                                                        </div>
                                                    </div>
                                                </div>
                                            );
                                        })}
                                    </div>

                                    {remainingCount > 0 && (
                                        <div className="bg-blue-50/40 dark:bg-slate-900 border border-dashed border-blue-200 dark:border-slate-800 rounded-xl p-2.5 text-center text-xs text-text-secondary font-medium mt-1">
                                            ✨ Và thêm <span className="text-primary font-bold">{remainingCount} nhóm khác</span> đã chọn — mỗi nhóm sẽ tự động nhận 1 biến thể AI riêng biệt khi đăng
                                        </div>
                                    )}
                                </div>
                            );
                        })()}

                        <div className="mb-4 sm:mb-6">
                            <div className="flex items-center justify-between gap-2 mb-2">
                                <div className="flex items-center gap-2 text-xs text-text-secondary">
                                    <label className="font-semibold uppercase tracking-wider">{t('image_label')}</label>
                                    {totalImages > 0 && (
                                        <>
                                            <span aria-hidden="true">·</span>
                                            <span className="font-medium tabular-nums">{totalImages} ảnh đã tải</span>
                                        </>
                                    )}
                                </div>
                                {totalImages > 0 && (
                                    <button
                                        type="button"
                                        onClick={() => onImagesChange([])}
                                        className="text-xs font-medium text-text-secondary hover:text-red-500 transition-colors px-2 py-1 rounded-lg hover:bg-red-50 dark:hover:bg-red-950/30 whitespace-nowrap"
                                    >
                                        Xóa tất cả
                                    </button>
                                )}
                            </div>
                            <div
                                className="group/upload border-2 border-dashed border-gray-200 dark:border-slate-600 rounded-2xl sm:rounded-3xl p-4 sm:p-6 flex flex-col items-center justify-center text-center hover:bg-blue-50/30 dark:hover:bg-slate-800/30 hover:border-primary/40 transition-all cursor-pointer bg-gray-50/50 dark:bg-slate-900/30"
                                onClick={() => fileInputRef.current && fileInputRef.current.click()}
                            >
                                <div className="bg-white dark:bg-slate-800 p-2.5 sm:p-3 rounded-full shadow-sm mb-2 sm:mb-3 group-hover/upload:scale-110 transition-transform duration-300">
                                    <span className="material-symbols-outlined text-xl sm:text-2xl text-primary/80">add_photo_alternate</span>
                                </div>
                                <p className="text-xs sm:text-sm text-text-main dark:text-gray-200 font-medium">{t('drag_drop')}</p>
                                <p className="text-[11px] sm:text-xs text-text-tertiary mt-1">PNG, JPG, GIF · Hỗ trợ chọn nhiều ảnh</p>
                                <input ref={fileInputRef} type="file" accept="image/*" multiple className="hidden" onChange={(e) => {
                                    const files = Array.from(e.target.files || []);
                                    files.forEach(f => {
                                        const r = new FileReader();
                                        r.onload = (ev) => onImagesChange(p => [...p, { id: Date.now() + '_' + Math.random().toString(36).substring(2, 9), data: ev.target.result }]);
                                        r.readAsDataURL(f);
                                    });
                                    e.target.value = '';
                                }} />
                            </div>
                            {totalImages > 0 && (
                                <>
                                    <div className="flex gap-3 sm:gap-4 mt-3 sm:mt-4 overflow-x-auto pb-2 pt-2.5 px-1 custom-scrollbar">
                                        {images.map((img, idx) => (
                                            <div key={img.id} className="relative w-20 h-20 sm:w-24 sm:h-24 flex-shrink-0 group">
                                                <div className="relative w-full h-full rounded-xl overflow-hidden shadow-md border-2 border-gray-200 dark:border-slate-600 group-hover:border-primary transition-all">
                                                    <img src={img.data} className="w-full h-full object-cover" alt={`Ảnh #${idx + 1}`} />
                                                    <span className="absolute bottom-0 left-0 bg-black/65 text-white text-[10px] font-bold px-1.5 py-0.5 rounded-tr-lg tabular-nums">
                                                        #{idx + 1}
                                                    </span>
                                                </div>
                                                <button
                                                    type="button"
                                                    aria-label={`Xóa ảnh #${idx + 1}`}
                                                    onClick={() => onImagesChange(p => p.filter(i => i.id !== img.id))}
                                                    className="absolute -top-2 -right-2 w-7 h-7 sm:w-6 sm:h-6 bg-white dark:bg-slate-700 text-red-500 rounded-full flex items-center justify-center opacity-100 sm:opacity-0 sm:group-hover:opacity-100 transition-all hover:bg-red-500 hover:text-white shadow-md border border-gray-200 dark:border-slate-600 z-10"
                                                >
                                                    <span className="material-symbols-outlined text-[15px] sm:text-[14px]">close</span>
                                                </button>
                                            </div>
                                        ))}
                                    </div>

                                    {setImagesPerPost && setShuffleImages && (
                                        <div className="mt-3 rounded-2xl bg-white dark:bg-slate-800/80 border border-slate-200/80 dark:border-slate-700/70 divide-y divide-slate-100 dark:divide-slate-700/60 overflow-hidden">
                                            {/* Row 1: Per-post image count with unified segmented control */}
                                            <div className="px-3.5 py-3 sm:px-4 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2.5 sm:gap-4">
                                                <div className="flex items-center gap-2.5 min-w-0">
                                                    <div className="w-8 h-8 rounded-lg bg-slate-100 dark:bg-slate-700/70 text-slate-600 dark:text-slate-300 flex items-center justify-center flex-shrink-0">
                                                        <span className="material-symbols-outlined text-[18px]">photo_library</span>
                                                    </div>
                                                    <div className="min-w-0">
                                                        <div className="text-[13px] font-semibold text-text-main dark:text-white leading-tight">
                                                            Số ảnh mỗi bài
                                                        </div>
                                                        <div className="text-[11px] text-text-secondary leading-snug mt-0.5 tabular-nums">
                                                            {isAllImagesSelected
                                                                ? `Đính kèm đủ ${totalImages} ảnh`
                                                                : `Chọn ${effectiveImagesPerPost} trên ${totalImages} ảnh`}
                                                        </div>
                                                    </div>
                                                </div>

                                                <div className="inline-flex items-center p-1 rounded-xl bg-slate-100/90 dark:bg-slate-900/80 border border-slate-200/70 dark:border-slate-700/60 w-full sm:w-auto gap-1 flex-shrink-0">
                                                    <button
                                                        type="button"
                                                        onClick={() => { setCountDraft(null); setImagesPerPost(0); }}
                                                        className={`flex-1 sm:flex-initial min-h-[38px] sm:min-h-[32px] px-3 rounded-lg text-xs font-semibold transition-all whitespace-nowrap cursor-pointer ${
                                                            isAllImagesSelected
                                                                ? 'bg-white dark:bg-slate-700 text-primary dark:text-white shadow-sm ring-1 ring-slate-200/70 dark:ring-slate-600/70'
                                                                : 'text-slate-500 dark:text-slate-400 hover:text-slate-800 dark:hover:text-slate-200'
                                                        }`}
                                                    >
                                                        Tất cả
                                                    </button>

                                                    <div
                                                        className={`inline-flex items-center flex-1 sm:flex-initial justify-between sm:justify-center rounded-lg px-1 min-h-[38px] sm:min-h-[32px] transition-all ${
                                                            !isAllImagesSelected
                                                                ? 'bg-white dark:bg-slate-700 shadow-sm ring-1 ring-slate-200/70 dark:ring-slate-600/70'
                                                                : 'text-slate-500 dark:text-slate-400'
                                                        }`}
                                                    >
                                                        <button
                                                            type="button"
                                                            aria-label="Giảm số ảnh mỗi bài"
                                                            disabled={effectiveImagesPerPost <= 1}
                                                            onClick={() => handleStepImagesPerPost(-1)}
                                                            className="w-8 h-8 sm:w-7 sm:h-7 rounded-md flex items-center justify-center text-slate-600 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-600/70 active:scale-95 disabled:opacity-35 disabled:cursor-not-allowed transition-all"
                                                        >
                                                            <span className="material-symbols-outlined text-[16px]">remove</span>
                                                        </button>

                                                        <div className="inline-flex items-center justify-center px-1.5 min-w-[54px] tabular-nums">
                                                            <input
                                                                type="text"
                                                                inputMode="numeric"
                                                                pattern="[0-9]*"
                                                                aria-label="Số lượng ảnh mỗi bài"
                                                                value={countDraft !== null ? countDraft : String(effectiveImagesPerPost)}
                                                                onChange={(e) => handleDirectImageCountInput(e.target.value)}
                                                                onFocus={(e) => e.target.select()}
                                                                onBlur={() => setCountDraft(null)}
                                                                className={`w-7 text-center text-[13px] font-bold bg-transparent outline-none tabular-nums ${
                                                                    !isAllImagesSelected
                                                                        ? 'text-text-main dark:text-white'
                                                                        : 'text-slate-600 dark:text-slate-300'
                                                                }`}
                                                            />
                                                            <span className="text-[11px] font-medium text-slate-400 dark:text-slate-500 select-none">
                                                                /{totalImages}
                                                            </span>
                                                        </div>

                                                        <button
                                                            type="button"
                                                            aria-label="Tăng số ảnh mỗi bài"
                                                            disabled={effectiveImagesPerPost >= totalImages}
                                                            onClick={() => handleStepImagesPerPost(1)}
                                                            className="w-8 h-8 sm:w-7 sm:h-7 rounded-md flex items-center justify-center text-slate-600 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-600/70 active:scale-95 disabled:opacity-35 disabled:cursor-not-allowed transition-all"
                                                        >
                                                            <span className="material-symbols-outlined text-[16px]">add</span>
                                                        </button>
                                                    </div>
                                                </div>
                                            </div>

                                            {/* Row 2: Independent image shuffle toggle + live rule summary */}
                                            <div className="px-3.5 py-3 sm:px-4 flex items-center justify-between gap-3">
                                                <div className="flex items-center gap-2.5 min-w-0 flex-1">
                                                    <div
                                                        className={`w-8 h-8 rounded-lg flex items-center justify-center flex-shrink-0 transition-colors ${
                                                            shuffleImages
                                                                ? 'bg-primary/10 text-primary'
                                                                : 'bg-slate-100 dark:bg-slate-700/70 text-slate-500 dark:text-slate-300'
                                                        }`}
                                                    >
                                                        <span className="material-symbols-outlined text-[18px]">
                                                            {shuffleImages ? 'shuffle' : 'repeat'}
                                                        </span>
                                                    </div>
                                                    <div className="min-w-0 flex-1">
                                                        <div className="text-[13px] font-semibold text-text-main dark:text-white leading-tight">
                                                            Xáo trộn ảnh
                                                        </div>
                                                        <div className="text-[11px] text-text-secondary leading-snug mt-0.5 tabular-nums">
                                                            {imageRuleSummaryText}
                                                        </div>
                                                    </div>
                                                </div>

                                                <div className="flex items-center gap-2 flex-shrink-0">
                                                    {totalImages > 1 && shuffleImages && onRerollImages && selectedGroups.size > 0 && (
                                                        <button
                                                            type="button"
                                                            onClick={onRerollImages}
                                                            className="inline-flex items-center gap-1 px-2.5 py-1.5 min-h-[36px] sm:min-h-[30px] rounded-lg text-[11px] font-semibold text-primary hover:bg-primary/10 transition-colors whitespace-nowrap"
                                                            title="Đổi lại tổ hợp ảnh ngẫu nhiên"
                                                        >
                                                            <span className="material-symbols-outlined text-[14px]">refresh</span>
                                                            <span>Đổi ảnh</span>
                                                        </button>
                                                    )}
                                                    <button
                                                        type="button"
                                                        role="switch"
                                                        aria-checked={shuffleImages}
                                                        aria-label="Bật hoặc tắt chế độ xáo trộn ảnh"
                                                        onClick={() => setShuffleImages(!shuffleImages)}
                                                        className="min-w-[44px] min-h-[44px] sm:min-h-[32px] flex items-center justify-end cursor-pointer focus:outline-none"
                                                    >
                                                        <span
                                                            className={`relative inline-flex h-[22px] w-10 flex-shrink-0 rounded-full border-2 border-transparent transition-colors duration-200 ease-in-out ${
                                                                shuffleImages ? 'bg-primary' : 'bg-slate-300 dark:bg-slate-600'
                                                            }`}
                                                        >
                                                            <span
                                                                aria-hidden="true"
                                                                className={`pointer-events-none inline-block h-[18px] w-[18px] transform rounded-full bg-white shadow-sm ring-0 transition duration-200 ease-in-out ${
                                                                    shuffleImages ? 'translate-x-[18px]' : 'translate-x-0'
                                                                }`}
                                                            ></span>
                                                        </span>
                                                    </button>
                                                </div>
                                            </div>
                                        </div>
                                    )}
                                </>
                            )}
                        </div>
                        <div className="flex flex-col gap-3 pt-4 sm:pt-5 border-t border-border-light">
                            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                                <div className="flex flex-col sm:flex-row sm:flex-wrap items-stretch sm:items-center gap-2.5">
                                    <button
                                        type="button"
                                        onClick={onTestAI}
                                        disabled={isRewriting}
                                        className={`w-full sm:w-auto min-h-[44px] sm:min-h-0 flex items-center justify-center gap-2 px-4 py-2.5 text-white text-xs font-bold rounded-xl shadow-md transition-all ${isRewriting ? 'bg-gradient-to-r from-violet-600 to-purple-600 cursor-not-allowed' : 'bg-gradient-to-r from-violet-600 to-purple-600 hover:from-violet-700 hover:to-purple-700 hover:shadow-lg active:scale-95'}`}
                                    >
                                        {isRewriting ? (
                                            <>
                                                <span className="material-symbols-outlined text-[16px] animate-spin">auto_awesome</span>
                                                Đang tối ưu AI...
                                            </>
                                        ) : (
                                            <>
                                                <span className="material-symbols-outlined text-[16px]">auto_awesome</span>
                                                Tối ưu chuyên nghiệp (AI)
                                            </>
                                        )}
                                    </button>
                                    {setWritingStyle && (
                                        <select
                                            value={writingStyle}
                                            onChange={e => setWritingStyle(e.target.value)}
                                            aria-label="Phong cách viết AI"
                                            className="w-full sm:w-auto min-h-[44px] sm:min-h-0 px-3 py-2.5 bg-gray-50 dark:bg-slate-900 border border-border-light dark:border-slate-700 rounded-xl text-xs font-semibold text-text-main dark:text-gray-200 outline-none focus:border-purple-500 cursor-pointer"
                                        >
                                            <option value="auto">Đa dạng chống spam (8 góc)</option>
                                            <option value="professional">Chuyên nghiệp &amp; Cao cấp</option>
                                            <option value="friendly">Thân thiện cộng đồng</option>
                                            <option value="promo">Chốt đơn &amp; Ưu đãi</option>
                                            <option value="concise">Ngắn gọn súc tích</option>
                                        </select>
                                    )}
                                </div>
                                <div className="flex items-center gap-3">
                                    <button
                                        type="button"
                                        role="switch"
                                        aria-checked={spinEnabled}
                                        className={`relative inline-flex h-6 w-11 flex-shrink-0 cursor-pointer rounded-full border-2 border-transparent transition-colors duration-200 ease-in-out focus:outline-none focus:ring-2 focus:ring-primary focus:ring-offset-2 ${spinEnabled ? 'bg-primary' : 'bg-gray-200 dark:bg-slate-600'}`}
                                        onClick={() => setSpinEnabled(!spinEnabled)}
                                    >
                                        <span
                                            aria-hidden="true"
                                            className={`pointer-events-none inline-block h-5 w-5 transform rounded-full bg-white shadow ring-0 transition duration-200 ease-in-out ${spinEnabled ? 'translate-x-5' : 'translate-x-0'}`}
                                        ></span>
                                    </button>
                                    <div className="text-sm">
                                        <span className="font-semibold text-text-main dark:text-gray-200 select-none block leading-tight">{t('spin_content')}</span>
                                        <p className="text-[11px] text-text-secondary mt-0.5">{t('spin_desc')}</p>
                                    </div>
                                </div>
                            </div>

                            {/* Reusable Prompt Selector & Quick Save Bar */}
                            {onSelectPrompt && onOpenPromptModal && (
                                <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2.5 px-3.5 py-2.5 rounded-xl bg-slate-50/90 dark:bg-slate-900/60 border border-slate-200/80 dark:border-slate-700/80">
                                    <div className="flex items-center gap-2 min-w-0 flex-1">
                                        <span className="material-symbols-outlined text-[17px] text-slate-500 dark:text-slate-400 flex-shrink-0">description</span>
                                        <label htmlFor="composer-saved-prompt-select" className="text-xs font-semibold text-slate-600 dark:text-slate-300 whitespace-nowrap shrink-0">
                                            Prompt AI
                                        </label>
                                        <select
                                            id="composer-saved-prompt-select"
                                            value={savedPrompts.some(p => p.id === activePromptId) ? activePromptId : 'default'}
                                            onChange={e => onSelectPrompt(e.target.value)}
                                            aria-label="Chọn Prompt AI đã lưu"
                                            className="flex-1 min-w-0 min-h-[38px] sm:min-h-[34px] px-2.5 py-1.5 bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-lg text-xs font-medium text-slate-800 dark:text-slate-100 focus:border-primary outline-none cursor-pointer"
                                        >
                                            <option value="default">Mặc định hệ thống</option>
                                            {savedPrompts.map(p => (
                                                <option key={p.id} value={p.id}>{p.name}</option>
                                            ))}
                                        </select>
                                    </div>
                                    <div className="flex items-center gap-2 shrink-0">
                                        {activePromptId !== 'default' && savedPrompts.some(p => p.id === activePromptId) && (
                                            <button
                                                type="button"
                                                onClick={() => onOpenPromptModal('edit', activePromptId, '')}
                                                className="min-h-[38px] sm:min-h-[34px] px-3 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 hover:bg-slate-100 dark:hover:bg-slate-700 text-xs font-semibold text-slate-700 dark:text-slate-200 transition-colors whitespace-nowrap shrink-0"
                                            >
                                                Sửa
                                            </button>
                                        )}
                                        <button
                                            type="button"
                                            onClick={() => onOpenPromptModal('create', null, '')}
                                            className="flex-1 sm:flex-initial min-h-[38px] sm:min-h-[34px] px-3 py-1.5 rounded-lg bg-slate-900 hover:bg-slate-800 dark:bg-primary dark:hover:bg-primary-hover text-white text-xs font-semibold inline-flex items-center justify-center gap-1 transition-colors whitespace-nowrap shrink-0"
                                        >
                                            <span className="material-symbols-outlined text-[15px]">add</span>
                                            <span>Thêm Prompt</span>
                                        </button>
                                        <button
                                            type="button"
                                            onClick={() => onOpenPromptModal('manage', activePromptId !== 'default' ? activePromptId : null, '')}
                                            className="min-h-[38px] sm:min-h-[34px] px-3 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 hover:bg-slate-100 dark:hover:bg-slate-700 text-xs font-semibold text-slate-700 dark:text-slate-200 transition-colors whitespace-nowrap shrink-0 tabular-nums"
                                        >
                                            Đã lưu ({savedPrompts.length})
                                        </button>
                                    </div>
                                </div>
                            )}

                            {spinEnabled && (
                                <div className="flex items-start gap-2 px-3.5 py-2.5 rounded-xl bg-purple-50/70 dark:bg-purple-900/20 border border-purple-200/70 dark:border-purple-800/40 text-xs text-purple-900 dark:text-purple-200">
                                    <span className="material-symbols-outlined text-[16px] text-purple-600 dark:text-purple-400 mt-0.5 flex-shrink-0">verified_user</span>
                                    <span>
                                        <strong>Bảo vệ chống spam đang bật:</strong> Khi đăng nhiều nhóm, Gemini AI sẽ tự động viết <strong>mỗi nhóm 1 bài hoàn toàn khác biệt</strong> (đổi câu mở đầu, góc tiếp cận, cấu trúc &amp; xáo trộn ảnh) nhưng vẫn giữ nguyên 100% giá bán, địa chỉ và Hotline/Zalo.
                                    </span>
                                </div>
                            )}
                        </div>
                    </div>
                </div>
            );
        }





        // GroupsPanel - Simple groups list for Post page
        function GroupsPanel({ fbUser, selectedPage = null, groups, selectedGroups, onToggleGroup, setSelectedGroups, onScan, onStopScan, onStartPost, onStopPost, isPosting, extensionStatus, onLoadDemoGroups, t, showToast, isScanningGroups, collections, setCollections }) {
            const [searchTerm, setSearchTerm] = useState('');
            
            const [isCreatingCollection, setIsCreatingCollection] = useState(false);
            const [newCollectionName, setNewCollectionName] = useState('');
            const [deleteConfirmTarget, setDeleteConfirmTarget] = useState(null); // null or { id, name }

            // Save currently selected groups as a collection
            const handleSaveCollection = () => {
                if (selectedGroups.size === 0) {
                    showToast('Vui lòng chọn ít nhất 1 nhóm để tạo bộ sưu tập!', 'error');
                    return;
                }
                if (!newCollectionName.trim()) {
                    showToast('Vui lòng nhập tên bộ sưu tập!', 'error');
                    return;
                }
                
                const newCol = {
                    id: Date.now() + '_' + Math.random().toString(36).substring(2, 9),
                    name: newCollectionName.trim(),
                    groupIds: Array.from(selectedGroups)
                };

                const updated = [...collections, newCol];
                setCollections(updated);
                setNewCollectionName('');
                setIsCreatingCollection(false);
                showToast(`⭐ Đã lưu bộ sưu tập "${newCol.name}"!`, 'success');
            };

            // Apply collection selection
            const handleApplyCollection = (col) => {
                const targetKeys = new Set((col.groupIds || []).map(id => String(id)));
                const validGroupIds = groups
                    .filter(g => targetKeys.has(String(g.id)))
                    .map(g => g.id);
                if (validGroupIds.length === 0) {
                    showToast('Không có nhóm nào trong bộ sưu tập này tồn tại trong danh sách!', 'error');
                    return;
                }
                
                setSelectedGroups(new Set(validGroupIds));
                showToast(`⭐ Đã chọn ${validGroupIds.length} nhóm từ bộ sưu tập "${col.name}"!`, 'success');
            };

            // Delete collection
            const handleDeleteCollection = (e, colId, colName) => {
                e.stopPropagation();
                setDeleteConfirmTarget({ id: colId, name: colName });
            };
            
            // Hàm bỏ dấu tiếng Việt để tìm kiếm
            const removeAccents = (str) => {
                return str ? str.normalize('NFD').replace(/[\u0300-\u036f]/g, '') : '';
            };
            
            const filteredGroups = groups.filter(g => 
                removeAccents(g.name.toLowerCase()).includes(removeAccents(searchTerm.toLowerCase()))
            );

            const isAllFilteredSelected = filteredGroups.length > 0 && filteredGroups.every(g => selectedGroups.has(g.id));

            const handleToggleAll = () => {
                const newSet = new Set(selectedGroups);
                if (isAllFilteredSelected) {
                    filteredGroups.forEach(g => newSet.delete(g.id));
                } else {
                    filteredGroups.forEach(g => newSet.add(g.id));
                }
                setSelectedGroups(newSet);
            };

            return (
                <div className="bg-card-light dark:bg-slate-800 rounded-2xl sm:rounded-3xl shadow-card ring-1 ring-border-light/50 flex flex-col h-[calc(100vh-13.5rem)] min-h-[420px] max-h-[640px] lg:h-[calc(100vh-6.5rem)] lg:max-h-[760px] lg:min-h-[500px] overflow-hidden">
                    <div className="p-3.5 sm:p-4 border-b border-border-light bg-gray-50/30 dark:bg-slate-800/50">
                        <div className="flex justify-between items-center mb-3">
                            <div className="flex items-center gap-2">
                                <svg viewBox="0 0 24 24" className="w-5 h-5 fill-primary"><path d="M16.67 13.13C18.04 14.06 19 15.32 19 17v3h4v-3c0-2.18-3.57-3.47-6.33-3.87zM15 12c2.21 0 4-1.79 4-4s-1.79-4-4-4c-.47 0-.91.1-1.33.24C14.5 5.27 15 6.58 15 8c0 1.42-.5 2.73-1.33 3.76.42.15.86.24 1.33.24zm-6 0c2.21 0 4-1.79 4-4s-1.79-4-4-4-4 1.79-4 4 1.79 4 4 4zm0 2c-2.67 0-8 1.34-8 4v2h16v-2c0-2.66-5.33-4-8-4z"/></svg>
                                <h2 className="font-semibold text-sm sm:text-base text-text-main dark:text-white">{t('groups_title')}</h2>
                            </div>
                            <span className="bg-gray-100 dark:bg-slate-700 text-text-secondary text-xs font-bold px-2 py-1 rounded-md tabular-nums">{groups.length}</span>
                        </div>
                        {isScanningGroups ? (
                            <button 
                                onClick={onStopScan} 
                                className="w-full min-h-[44px] font-semibold py-2.5 px-4 rounded-xl shadow-lg bg-rose-500 hover:bg-rose-600 text-white transition-all flex justify-center items-center gap-2 active:scale-95 animate-pulse"
                            >
                                <span className="material-symbols-outlined text-[18px] animate-spin">sync</span>
                                <span>Dừng quét nhóm</span>
                            </button>
                        ) : (
                            <button 
                                onClick={onScan} 
                                className="w-full min-h-[44px] font-semibold py-2.5 px-4 rounded-xl shadow-lg bg-primary hover:bg-primary-hover text-white transition-all flex justify-center items-center gap-2 active:scale-95"
                            >
                                <svg className="w-5 h-5 fill-current" viewBox="0 0 24 24">
                                    <path d="M24 12.073c0-6.627-5.373-12-12-12s-12 5.373-12 12c0 5.99 4.388 10.954 10.125 11.854v-8.385H7.078v-3.47h3.047V9.43c0-3.007 1.792-4.669 4.533-4.669 1.312 0 2.686.235 2.686.235v2.953H15.83c-1.491 0-1.956.925-1.956 1.874v2.25h3.328l-.532 3.47h-2.796v8.385C19.612 23.027 24 18.062 24 12.073z"/>
                                </svg>
                                <span>
                                    {!fbUser
                                        ? 'Kết nối Facebook'
                                        : selectedPage
                                            ? `Quét nhóm của Trang`
                                            : t('scan_groups')}
                                </span>
                            </button>
                        )}
                        {selectedPage && (
                            <p className="mt-2 text-[11px] text-purple-700 dark:text-purple-300 bg-purple-50/70 dark:bg-purple-900/20 border border-purple-200/60 dark:border-purple-800/40 rounded-lg px-2.5 py-1.5 leading-snug">
                                Đang chọn Trang <strong>{selectedPage.name}</strong>. Hãy chuyển sang tư cách Trang này trên tab Facebook trước khi bấm quét để lấy đúng các nhóm Trang đã tham gia.
                            </p>
                        )}
                        
                        {groups.length > 0 && (
                            <div className="mt-3 relative">
                                <span className="material-symbols-outlined absolute left-3 top-1/2 -translate-y-1/2 text-gray-400 text-[18px]">search</span>
                                <input 
                                    type="text" 
                                    placeholder="Tìm kiếm nhóm..." 
                                    value={searchTerm}
                                    onChange={(e) => setSearchTerm(e.target.value)}
                                    className="w-full min-h-[42px] bg-white dark:bg-slate-900 border border-gray-200 dark:border-slate-700 rounded-xl py-2 pl-9 pr-4 text-sm focus:ring-2 focus:ring-primary/20 focus:border-primary transition-all text-text-main dark:text-gray-200 placeholder:text-gray-400 outline-none"
                                />
                            </div>
                        )}

                        {/* Favorite Collections Section */}
                        {groups.length > 0 && (
                            <div className="mt-3 border-t border-gray-100 dark:border-slate-700/50 pt-2.5">
                                <div className="flex items-center justify-between mb-2">
                                    <span className="text-[10px] font-bold text-text-secondary uppercase tracking-wider flex items-center gap-1">
                                        <span className="material-symbols-outlined text-[13px] text-amber-500">star</span>
                                        Bộ sưu tập ({collections.length})
                                    </span>
                                    
                                    {!isCreatingCollection && (
                                        <button 
                                            onClick={() => {
                                                if (selectedGroups.size === 0) {
                                                    showToast('Vui lòng tích chọn các nhóm ở dưới trước khi bấm lưu!', 'info');
                                                    return;
                                                }
                                                setIsCreatingCollection(true);
                                            }}
                                            className="min-h-[32px] px-2 -mr-2 text-[11px] font-bold text-primary hover:underline flex items-center gap-0.5"
                                        >
                                            <span className="material-symbols-outlined text-[13px]">add</span>
                                            Lưu nhóm đã chọn
                                        </button>
                                    )}
                                </div>

                                {isCreatingCollection && (
                                    <div className="flex items-center gap-1.5 mb-2 bg-amber-500/5 dark:bg-amber-500/10 border border-amber-500/20 rounded-xl p-1.5">
                                        <input 
                                            type="text"
                                            placeholder="Tên bộ sưu tập..."
                                            value={newCollectionName}
                                            onChange={(e) => setNewCollectionName(e.target.value)}
                                            className="flex-1 min-h-[38px] bg-white dark:bg-slate-900 border border-gray-200 dark:border-slate-700 rounded-lg px-2.5 py-1 text-xs outline-none focus:border-primary text-text-main dark:text-gray-200"
                                            onKeyDown={(e) => {
                                                if (e.key === 'Enter') handleSaveCollection();
                                                if (e.key === 'Escape') setIsCreatingCollection(false);
                                            }}
                                        />
                                        <button 
                                            onClick={handleSaveCollection}
                                            className="min-h-[38px] bg-amber-500 hover:bg-amber-600 text-white text-xs font-bold px-3 py-1 rounded-lg shadow-sm"
                                        >
                                            Lưu
                                        </button>
                                        <button 
                                            onClick={() => setIsCreatingCollection(false)}
                                            className="min-h-[38px] bg-gray-100 dark:bg-slate-700 text-text-secondary hover:bg-gray-200 text-xs font-bold px-2.5 py-1 rounded-lg"
                                        >
                                            Hủy
                                        </button>
                                    </div>
                                )}

                                <div className="flex gap-2 overflow-x-auto pb-1 custom-scrollbar scrollbar-thin">
                                    {collections.length === 0 ? (
                                        <div className="text-[11px] text-text-tertiary italic py-1">
                                            Chưa có bộ sưu tập nào. Tích chọn nhóm bên dưới rồi bấm "Lưu nhóm đã chọn".
                                        </div>
                                    ) : (
                                        collections.map(col => (
                                            <div 
                                                key={col.id}
                                                onClick={() => handleApplyCollection(col)}
                                                className="flex items-center gap-1.5 pl-3 pr-1.5 py-1.5 min-h-[34px] bg-gradient-to-r from-amber-50/70 to-orange-50/70 dark:from-slate-800/80 dark:to-slate-800/80 hover:from-amber-100/70 hover:to-orange-100/70 dark:hover:from-slate-700/80 dark:hover:to-slate-700/80 border border-amber-200/50 dark:border-slate-700 rounded-full cursor-pointer text-xs font-semibold text-amber-800 dark:text-amber-400 hover:text-amber-900 transition-all shadow-sm flex-shrink-0 group/pill"
                                            >
                                                <span>⭐ {col.name} ({col.groupIds.length})</span>
                                                <button
                                                    type="button"
                                                    onClick={(e) => handleDeleteCollection(e, col.id, col.name)}
                                                    className="w-6 h-6 rounded-full flex items-center justify-center text-text-tertiary hover:bg-red-500 hover:text-white transition-colors"
                                                    title="Xóa bộ sưu tập này"
                                                >
                                                    <span className="material-symbols-outlined text-[13px]">close</span>
                                                </button>
                                            </div>
                                        ))
                                    )}
                                </div>
                            </div>
                        )}
                    </div>

                    {groups.length > 0 && (
                        <div className="px-3.5 sm:px-4 py-2 flex justify-between items-center border-b border-border-light bg-gray-50/50 dark:bg-slate-800/30">
                            <label className="flex items-center gap-2.5 cursor-pointer group min-h-[36px]">
                                <input 
                                    type="checkbox" 
                                    checked={isAllFilteredSelected}
                                    onChange={handleToggleAll}
                                    className="w-5 h-5 sm:w-4 sm:h-4 rounded border-gray-300 text-primary focus:ring-primary"
                                />
                                <span className="text-xs font-bold text-text-secondary group-hover:text-primary transition-colors">
                                    {isAllFilteredSelected ? 'Bỏ chọn tất cả' : 'Chọn tất cả nhóm này'}
                                </span>
                            </label>
                            <span className="text-[11px] font-bold text-primary bg-primary/10 px-2.5 py-0.5 rounded-full tabular-nums">
                                {selectedGroups.size} đã chọn
                            </span>
                        </div>
                    )}

                    <div className="flex-1 overflow-y-auto p-2 space-y-1 custom-scrollbar bg-white dark:bg-slate-900">
                        {filteredGroups.length === 0 ? (
                            <div className="flex flex-col items-center justify-center h-40 text-gray-400">
                                <span className="material-symbols-outlined text-4xl mb-2 opacity-50">search_off</span>
                                <p className="text-sm">Không tìm thấy nhóm nào</p>
                            </div>
                        ) : (
                            filteredGroups.map(g => (
                                <div key={g.id} onClick={() => onToggleGroup(g.id)} className={`flex items-center gap-3 px-3 py-2.5 min-h-[52px] rounded-xl border cursor-pointer transition-colors active:scale-[0.99] ${selectedGroups.has(g.id) ? 'bg-blue-50/60 dark:bg-blue-900/20 border-blue-200 dark:border-blue-800' : 'border-transparent hover:bg-gray-50 dark:hover:bg-slate-800'}`}>
                                    <input type="checkbox" checked={selectedGroups.has(g.id)} onChange={() => { }} className="w-5 h-5 sm:w-4 sm:h-4 text-primary pointer-events-none flex-shrink-0" />
                                    <div className="w-8 h-8 rounded-full bg-gray-200 dark:bg-slate-700 flex items-center justify-center text-xs font-bold text-gray-500 flex-shrink-0 bg-cover bg-center" style={{ backgroundImage: g.image ? `url(${g.image})` : undefined }}>
                                        {!g.image && (g.name || 'GR').substring(0, 2).toUpperCase()}
                                    </div>
                                    <div className="flex-1 min-w-0">
                                        <h4 className="text-sm font-medium text-text-main dark:text-gray-200 truncate">{g.name}</h4>
                                    </div>
                                </div>
                            ))
                        )}
                    </div>
                    <div className="p-3.5 sm:p-4 border-t border-border-light bg-gray-50/80 dark:bg-slate-800/80 space-y-2.5 sm:space-y-3">
                        <div className="flex justify-between items-center text-sm">
                            <span className="text-text-secondary">{t('selected')}</span>
                            <span className="font-bold text-primary tabular-nums">{selectedGroups.size} groups</span>
                        </div>
                        {isPosting ? (
                            <button
                                onClick={onStopPost}
                                className="w-full min-h-[48px] font-semibold py-3 px-4 rounded-xl shadow-lg transition-all flex justify-center items-center gap-2 bg-rose-500 hover:bg-rose-600 text-white active:scale-95"
                            >
                                <span className="material-symbols-outlined text-[18px]">stop_circle</span>
                                <span>{t('stop')}</span>
                            </button>
                        ) : (
                            <button 
                                onClick={groups.length === 0 || isScanningGroups ? () => showToast(isScanningGroups ? 'Vui lòng chờ quét xong danh sách nhóm' : 'Vui lòng Quét nhóm trước khi thực hiện chức năng này', 'error') : onStartPost} 
                                className={`w-full min-h-[48px] font-semibold py-3 px-4 rounded-xl shadow-lg transition-all flex justify-center items-center gap-2 active:scale-[0.98] ${groups.length === 0 || isScanningGroups ? 'bg-gray-400 text-white cursor-not-allowed opacity-70' : 'bg-primary hover:bg-primary-hover text-white'}`}
                            >
                                <span>{t('start_post')}</span>
                                <span className="material-symbols-outlined text-[18px]">send</span>
                            </button>
                        )}
                    </div>

                    {/* Modern Custom Delete Confirmation Modal */}
                    {deleteConfirmTarget && (
                        <div className="fixed inset-0 bg-slate-900/60 backdrop-blur-sm z-[9999] flex items-center justify-center p-4">
                            <div className="bg-white dark:bg-slate-800 rounded-3xl p-6 max-w-sm w-full shadow-2xl border border-gray-100 dark:border-slate-700/50 transform scale-100 transition-all duration-300">
                                <div className="flex flex-col items-center text-center">
                                    <div className="bg-red-50 dark:bg-red-950/30 text-red-500 rounded-full w-12 h-12 flex items-center justify-center mb-4 shadow-sm">
                                        <span className="material-symbols-outlined text-[24px]">delete_forever</span>
                                    </div>
                                    
                                    <h3 className="font-bold text-lg text-text-main dark:text-white mb-2">Xóa bộ sưu tập?</h3>
                                    
                                    <p className="text-sm text-text-secondary dark:text-gray-300 mb-6 leading-relaxed">
                                        Bạn có chắc chắn muốn xóa bộ sưu tập <span className="font-bold text-red-500">"{deleteConfirmTarget.name}"</span>?
                                        <br />
                                        Hành động này không thể khôi phục lại.
                                    </p>
                                    
                                    <div className="flex gap-3 w-full">
                                        <button 
                                            onClick={() => setDeleteConfirmTarget(null)}
                                            className="flex-1 py-2.5 px-4 bg-gray-100 dark:bg-slate-700 text-text-secondary hover:bg-gray-200 dark:hover:bg-slate-600 rounded-xl font-semibold text-xs transition-all outline-none"
                                        >
                                            Hủy bỏ
                                        </button>
                                        <button 
                                            onClick={() => {
                                                const updated = collections.filter(c => c.id !== deleteConfirmTarget.id);
                                                setCollections(updated);
                                                showToast(`Đã xóa bộ sưu tập "${deleteConfirmTarget.name}"`, 'info');
                                                setDeleteConfirmTarget(null);
                                            }}
                                            className="flex-1 py-2.5 px-4 bg-red-500 hover:bg-red-600 text-white rounded-xl font-semibold text-xs shadow-lg shadow-red-500/20 hover:shadow-red-500/30 transition-all active:scale-95 outline-none"
                                        >
                                            Đồng ý xóa
                                        </button>
                                    </div>
                                </div>
                            </div>
                        </div>
                    )}
                </div>
            );
        }

        // SharePage - Full page for sharing posts from Facebook Pages
        function SharePage({
            fbUser, t, fbPages, selectedPage, setSelectedPage, pageUrl, setPageUrl,
            pagePosts, selectedPosts, onTogglePost, onToggleAllPosts,
            groups, selectedGroups, onToggleGroup, onToggleAll,
            onFetchPages, onGetCurrentPage, onAddManualPost, onScan, onStopScan,
            onScanPagePosts, onSharePosts, onStopShare,
            shareCaption, setShareCaption, spinEnabled,
            isFetchingPages, isScanning, isSharing,
            installedExtVersion, requiredExtVersion, duplicateExtCount,
            shareCountdown, shareDelayMin, setShareDelayMin, shareDelayMax, setShareDelayMax,
            logs, progress, showToast, isScanningGroups,
            successItems, isCheckingStatus, checkProgress, onCheckAllStatus, onCheckSingleStatus, onStopCheckStatus, onClearSuccessItems,
            collections = [], onSaveLiveGroupsCollection
        }) {
            const [manualPostUrl, setManualPostUrl] = useState('');
            const [pageSearch, setPageSearch] = useState('');
            const [mobileShareStep, setMobileShareStep] = useState(1);

            const filteredPages = fbPages.filter(p =>
                !pageSearch.trim() || String(p.name || '').toLowerCase().includes(pageSearch.trim().toLowerCase())
            );

            const handleManualSubmit = () => {
                if (onAddManualPost && onAddManualPost(manualPostUrl)) {
                    setManualPostUrl('');
                }
            };

            const isOutdatedExt = Boolean(installedExtVersion && requiredExtVersion && installedExtVersion !== requiredExtVersion);
            const hasDuplicateExt = duplicateExtCount > 1;

            return (
                <>
                    <div className="mb-3.5 sm:mb-6 lg:mb-8">
                        <h1 className="hidden lg:block text-3xl font-bold tracking-tight text-text-main dark:text-white mb-1.5">{t('nav_share')}</h1>
                        <p className="hidden lg:block text-text-secondary text-sm">{t('nav_share_desc')}</p>

                        {/* Mobile 3-Step Switcher */}
                        <div className="lg:hidden grid grid-cols-3 gap-1 p-1 bg-slate-200/70 dark:bg-slate-800/90 rounded-2xl border border-slate-200/80 dark:border-slate-700/80">
                            <button
                                type="button"
                                onClick={() => setMobileShareStep(1)}
                                className={`flex items-center justify-center gap-1 min-h-[42px] px-2 rounded-xl text-xs font-bold transition-all whitespace-nowrap ${mobileShareStep === 1 ? 'bg-white dark:bg-slate-700 text-purple-600 dark:text-white shadow-sm' : 'text-slate-600 dark:text-slate-400'}`}
                            >
                                <span>1. Trang</span>
                            </button>
                            <button
                                type="button"
                                onClick={() => setMobileShareStep(2)}
                                className={`flex items-center justify-center gap-1 min-h-[42px] px-2 rounded-xl text-xs font-bold transition-all whitespace-nowrap ${mobileShareStep === 2 ? 'bg-white dark:bg-slate-700 text-pink-600 dark:text-white shadow-sm' : 'text-slate-600 dark:text-slate-400'}`}
                            >
                                <span className="tabular-nums">2. Bài ({selectedPosts.size})</span>
                            </button>
                            <button
                                type="button"
                                onClick={() => setMobileShareStep(3)}
                                className={`flex items-center justify-center gap-1 min-h-[42px] px-2 rounded-xl text-xs font-bold transition-all whitespace-nowrap ${mobileShareStep === 3 ? 'bg-white dark:bg-slate-700 text-primary dark:text-white shadow-sm' : 'text-slate-600 dark:text-slate-400'}`}
                            >
                                <span className="tabular-nums">3. Nhóm ({selectedGroups.size})</span>
                            </button>
                        </div>
                    </div>

                    {(isOutdatedExt || hasDuplicateExt) && (
                        <div className="mb-4 sm:mb-5 p-3.5 sm:p-4 rounded-2xl bg-rose-50 dark:bg-rose-950/30 border border-rose-200 dark:border-rose-800 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                            <div className="flex items-start gap-2.5 text-xs sm:text-sm text-rose-700 dark:text-rose-300">
                                <span className="material-symbols-outlined text-[20px] shrink-0 mt-0.5">warning</span>
                                <div>
                                    {hasDuplicateExt ? (
                                        <p className="font-bold">Phát hiện {duplicateExtCount} bản Extension đang cùng bật trong Chrome!</p>
                                    ) : (
                                        <p className="font-bold">Chrome vẫn đang chạy Extension bản cũ (v{installedExtVersion}) — cần cập nhật lên v{requiredExtVersion}!</p>
                                    )}
                                    <p className="text-xs opacity-90 mt-0.5">
                                        Bản cũ có thể gây bấm nhầm chia sẻ lên trang cá nhân. Hãy mở <code className="px-1 py-0.5 rounded bg-rose-100 dark:bg-rose-900/50 font-mono">chrome://extensions</code>, <strong>xóa toàn bộ bản cũ</strong> rồi nạp thư mục <strong>fb-tool-ext-v{requiredExtVersion}</strong> và F5 lại trang.
                                    </p>
                                </div>
                            </div>
                        </div>
                    )}

                    <div className="grid grid-cols-1 lg:grid-cols-3 gap-4 sm:gap-6 items-start">
                        {/* Step 1: Select/Enter Page */}
                        <div className={`${mobileShareStep === 1 ? 'block' : 'hidden lg:block'} bg-card-light dark:bg-slate-800 rounded-2xl sm:rounded-3xl shadow-card ring-1 ring-border-light/50 p-4 sm:p-5`}>
                            <div className="flex items-center justify-between gap-2 mb-4">
                                <div className="flex items-center gap-2 min-w-0">
                                    <span className="w-6 h-6 rounded-full bg-purple-500 text-white text-xs font-bold flex items-center justify-center flex-shrink-0">1</span>
                                    <h3 className="font-semibold text-text-main dark:text-white truncate">{t('select_page')}</h3>
                                </div>
                                {fbPages.length > 0 && (
                                    <span className="bg-purple-100 dark:bg-purple-900/30 text-purple-600 dark:text-purple-300 text-xs font-semibold px-2 py-0.5 rounded-full shrink-0">
                                        {fbPages.length} Pages
                                    </span>
                                )}
                            </div>

                            {/* Fetch Pages Button */}
                            <button
                                type="button"
                                onClick={onFetchPages}
                                disabled={isFetchingPages}
                                className={`w-full font-semibold py-2.5 px-4 rounded-xl border transition-all flex justify-center items-center gap-2 mb-2.5 text-sm ${isFetchingPages ? 'bg-gray-100 dark:bg-slate-800 text-gray-400 border-gray-200 dark:border-slate-700 cursor-not-allowed' : 'bg-primary/10 text-primary border-primary/20 hover:bg-primary/20'}`}
                            >
                                <svg className="w-4 h-4 fill-current shrink-0" viewBox="0 0 24 24">
                                    <path d="M24 12.073c0-6.627-5.373-12-12-12s-12 5.373-12 12c0 5.99 4.388 10.954 10.125 11.854v-8.385H7.078v-3.47h3.047V9.43c0-3.007 1.792-4.669 4.533-4.669 1.312 0 2.686.235 2.686.235v2.953H15.83c-1.491 0-1.956.925-1.956 1.874v2.25h3.328l-.532 3.47h-2.796v8.385C19.612 23.027 24 18.062 24 12.073z"/>
                                </svg>
                                <span>{!fbUser ? 'Kết nối Facebook' : t('fetch_pages')}</span>
                                {isFetchingPages && <span className="material-symbols-outlined text-[18px] animate-spin">progress_activity</span>}
                            </button>

                            <button
                                type="button"
                                onClick={onGetCurrentPage}
                                disabled={isFetchingPages || isScanning}
                                className={`w-full font-semibold py-2.5 px-4 rounded-xl border transition-all flex justify-center items-center gap-2 mb-1.5 text-sm ${isFetchingPages || isScanning ? 'bg-gray-100 dark:bg-slate-800 text-gray-400 border-gray-200 dark:border-slate-700 cursor-not-allowed' : 'bg-blue-50 dark:bg-blue-900/20 text-blue-600 dark:text-blue-300 border-blue-200 dark:border-blue-800 hover:bg-blue-100 dark:hover:bg-blue-900/40'}`}
                            >
                                <span className="material-symbols-outlined text-[18px]">tab</span>
                                <span>Lấy Page đang mở</span>
                            </button>
                            <p className="text-[11px] text-text-tertiary mb-3">Mở tab Fanpage trên Chrome hoặc chuyển sang tư cách Page rồi bấm.</p>

                            {/* Pages List with Search when > 4 pages */}
                            {fbPages.length > 0 && (
                                <div className="mb-3">
                                    {fbPages.length > 4 && (
                                        <div className="relative mb-2">
                                            <span className="material-symbols-outlined text-[16px] text-gray-400 absolute left-2.5 top-1/2 -translate-y-1/2">search</span>
                                            <input
                                                type="text"
                                                value={pageSearch}
                                                onChange={(e) => setPageSearch(e.target.value)}
                                                placeholder={`Tìm trong ${fbPages.length} Pages...`}
                                                className="w-full pl-8 pr-3 py-1.5 bg-gray-50 dark:bg-slate-900 border border-gray-200 dark:border-slate-700 rounded-xl text-xs focus:ring-2 focus:ring-purple-500/20 focus:border-purple-500"
                                            />
                                        </div>
                                    )}
                                    <div className="space-y-1.5 max-h-56 overflow-y-auto pr-1">
                                        {filteredPages.map(p => (
                                            <div key={p.id} onClick={() => { setSelectedPage(p); setPageUrl(p.url || `https://www.facebook.com/profile.php?id=${p.id}`); }} className={`flex items-center gap-2.5 p-2 rounded-xl cursor-pointer transition-colors ${(selectedPage && selectedPage.id === p.id) ? 'bg-purple-100 dark:bg-purple-900/30 border border-purple-300 dark:border-purple-700' : 'hover:bg-gray-100 dark:hover:bg-slate-700 border border-transparent'}`}>
                                                {p.image ? (
                                                    <div className="w-8 h-8 rounded-lg bg-gray-200 dark:bg-slate-600 shrink-0 bg-cover bg-center" style={{ backgroundImage: `url(${p.image})` }}></div>
                                                ) : (
                                                    <div className="w-8 h-8 rounded-lg bg-purple-500/15 text-purple-600 dark:text-purple-300 shrink-0 flex items-center justify-center font-bold text-xs">
                                                        {(p.name || 'P').charAt(0).toUpperCase()}
                                                    </div>
                                                )}
                                                <span className="text-sm font-medium text-text-main dark:text-gray-200 truncate">{p.name}</span>
                                            </div>
                                        ))}
                                        {filteredPages.length === 0 && (
                                            <p className="text-xs text-center text-text-tertiary py-3">Không tìm thấy Page phù hợp.</p>
                                        )}
                                    </div>
                                </div>
                            )}

                            <div className="text-xs text-text-tertiary text-center my-2">{t('or_enter_url')}</div>

                            {/* Manual URL Input */}
                            <input
                                type="text"
                                value={pageUrl}
                                onChange={(e) => setPageUrl(e.target.value)}
                                onKeyDown={(e) => { if (e.key === 'Enter' && pageUrl.trim() && !isScanning) onScanPagePosts(); }}
                                placeholder={t('page_url_placeholder')}
                                className="w-full px-3 py-2.5 bg-white dark:bg-slate-900 border border-gray-200 dark:border-slate-700 rounded-xl text-sm focus:ring-2 focus:ring-purple-500/20 focus:border-purple-500 mb-1.5"
                            />
                            <p className="text-[11px] text-text-tertiary mb-3">Hỗ trợ link Fanpage hoặc dán trực tiếp link bài viết / Reels.</p>

                            <button
                                type="button"
                                onClick={onScanPagePosts}
                                disabled={isScanning || !pageUrl.trim()}
                                className={`w-full font-semibold py-2.5 px-4 rounded-xl shadow-lg transition-all flex justify-center items-center gap-2 text-sm ${!pageUrl.trim() || isScanning ? 'bg-gray-400 text-white cursor-not-allowed opacity-70' : 'bg-purple-500 hover:bg-purple-600 text-white'}`}
                            >
                                {isScanning ? (
                                    <><span className="material-symbols-outlined text-[18px] animate-spin">progress_activity</span><span>{t('scanning_posts')}</span></>
                                ) : (
                                    <><span className="material-symbols-outlined text-[18px]">manage_search</span><span>{t('scan_page_posts')}</span></>
                                )}
                            </button>
                        </div>

                        {/* Step 2: Select Posts */}
                        <div className={`${mobileShareStep === 2 ? 'flex' : 'hidden lg:flex'} bg-card-light dark:bg-slate-800 rounded-2xl sm:rounded-3xl shadow-card ring-1 ring-border-light/50 p-4 sm:p-5 flex-col min-h-[340px] lg:h-[510px]`}>
                            <div className="flex items-center justify-between gap-2 mb-3">
                                <div className="flex items-center gap-2 min-w-0">
                                    <span className="w-6 h-6 rounded-full bg-pink-500 text-white text-xs font-bold flex items-center justify-center flex-shrink-0">2</span>
                                    <h3 className="font-semibold text-text-main dark:text-white truncate">{t('page_posts_title')}</h3>
                                    {pagePosts.length > 0 && <span className="bg-pink-100 dark:bg-pink-900/30 text-pink-600 dark:text-pink-300 text-xs px-2 py-0.5 rounded-full shrink-0">{selectedPosts.size}/{pagePosts.length}</span>}
                                </div>
                                {pagePosts.length > 0 && onToggleAllPosts && (
                                    <button
                                        type="button"
                                        onClick={onToggleAllPosts}
                                        className="text-[11px] font-semibold text-pink-600 dark:text-pink-400 hover:underline shrink-0"
                                    >
                                        {selectedPosts.size === pagePosts.length ? 'Bỏ chọn' : 'Chọn hết'}
                                    </button>
                                )}
                            </div>

                            {/* Quick Direct Post Link Input */}
                            <div className="flex items-center gap-1.5 mb-3">
                                <input
                                    type="text"
                                    value={manualPostUrl}
                                    onChange={(e) => setManualPostUrl(e.target.value)}
                                    onKeyDown={(e) => { if (e.key === 'Enter') handleManualSubmit(); }}
                                    placeholder="Hoặc dán trực tiếp link bài viết/Reel..."
                                    className="flex-1 min-w-0 px-3 py-2 bg-gray-50 dark:bg-slate-900 border border-gray-200 dark:border-slate-700 rounded-xl text-xs focus:ring-2 focus:ring-pink-500/20 focus:border-pink-500"
                                />
                                <button
                                    type="button"
                                    onClick={handleManualSubmit}
                                    disabled={!manualPostUrl.trim()}
                                    title="Thêm link bài viết để chia sẻ ngay"
                                    className="px-3 py-2 rounded-xl bg-pink-500 hover:bg-pink-600 disabled:bg-gray-300 dark:disabled:bg-slate-700 text-white text-xs font-semibold flex items-center gap-1 shrink-0 transition-colors"
                                >
                                    <span className="material-symbols-outlined text-[16px]">add_link</span>
                                    <span>Thêm</span>
                                </button>
                            </div>

                            <div className="flex-1 overflow-y-auto space-y-2 pr-0.5">
                                {pagePosts.length === 0 ? (
                                    <div className="flex flex-col items-center justify-center h-full text-gray-400 py-8 text-center px-3">
                                        <span className="material-symbols-outlined text-3xl mb-2 opacity-50">article</span>
                                        <p className="text-sm font-medium">{t('no_posts_found')}</p>
                                        <p className="text-xs text-text-tertiary mt-1">Chọn Page ở Bước 1 để quét, hoặc dán link bài viết vào ô phía trên.</p>
                                    </div>
                                ) : (
                                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                                        {pagePosts.map(p => (
                                            <div key={p.id} onClick={() => onTogglePost(p.id)} className={`relative group rounded-xl cursor-pointer overflow-hidden border transition-all ${selectedPosts.has(p.id) ? 'ring-2 ring-pink-500 border-pink-500 bg-pink-50 dark:bg-pink-900/20' : 'border-gray-200 dark:border-slate-700 hover:border-pink-300 dark:hover:border-pink-700 hover:shadow-md'}`}>
                                                {/* Selection Indicator */}
                                                <div className={`absolute top-2 left-2 z-10 w-5 h-5 rounded-full border-2 flex items-center justify-center transition-colors ${selectedPosts.has(p.id) ? 'bg-pink-500 border-pink-500' : 'bg-white/80 border-gray-400'}`}>
                                                    {selectedPosts.has(p.id) && <span className="material-symbols-outlined text-white text-[14px] font-bold">check</span>}
                                                </div>

                                                {/* External link preview */}
                                                {p.url && (
                                                    <a
                                                        href={p.url}
                                                        target="_blank"
                                                        rel="noreferrer"
                                                        onClick={(e) => e.stopPropagation()}
                                                        title="Mở bài viết gốc"
                                                        className="absolute top-2 right-2 z-10 w-6 h-6 rounded-full bg-black/50 hover:bg-black/75 text-white flex items-center justify-center transition-colors"
                                                    >
                                                        <span className="material-symbols-outlined text-[13px]">open_in_new</span>
                                                    </a>
                                                )}

                                                {/* Media Thumbnail */}
                                                <div className="aspect-video bg-gray-100 dark:bg-slate-700 w-full relative">
                                                    {p.media ? (
                                                        <>
                                                            {p.type === 'video' ? (
                                                                <video src={p.media} className="w-full h-full object-cover" muted />
                                                            ) : (
                                                                <img src={p.media} className="w-full h-full object-cover" loading="lazy" />
                                                            )}
                                                            {p.type === 'video' && (
                                                                <div className="absolute inset-0 flex items-center justify-center bg-black/30">
                                                                    <span className="material-symbols-outlined text-white text-3xl opacity-80">play_circle</span>
                                                                </div>
                                                            )}
                                                        </>
                                                    ) : (
                                                        <div className="flex items-center justify-center h-full text-gray-300">
                                                            <span className="material-symbols-outlined text-4xl">{p.type === 'video' ? 'play_circle' : 'text_fields'}</span>
                                                        </div>
                                                    )}
                                                    {/* Time Badge */}
                                                    {p.time && <span className="absolute bottom-1 right-1 bg-black/60 text-white text-[10px] px-1.5 py-0.5 rounded backdrop-blur-sm">{p.time}</span>}
                                                </div>

                                                {/* Text Content + Source URL */}
                                                <div className="p-2.5">
                                                    <p className="text-xs text-text-main dark:text-gray-200 line-clamp-2 leading-relaxed min-h-[2.5em]">{p.text || '(Không có nội dung)'}</p>
                                                    {p.url && (
                                                        <p className="text-[10px] text-text-tertiary truncate mt-1 font-mono" title={p.url}>
                                                            {p.url.replace(/^https?:\/\/(www\.)?facebook\.com\//i, '')}
                                                        </p>
                                                    )}
                                                </div>
                                            </div>
                                        ))}
                                    </div>
                                )}
                            </div>
                        </div>

                        {/* Step 3: Select Groups & Share */}
                        <div className={`${mobileShareStep === 3 ? 'flex' : 'hidden lg:flex'} bg-card-light dark:bg-slate-800 rounded-2xl sm:rounded-3xl shadow-card ring-1 ring-border-light/50 p-4 sm:p-5 flex-col min-h-[360px] lg:h-[510px]`}>
                            <div className="flex items-center justify-between mb-3">
                                <div className="flex items-center gap-2">
                                    <span className="w-6 h-6 rounded-full bg-blue-500 text-white text-xs font-bold flex items-center justify-center flex-shrink-0">3</span>
                                    <h3 className="font-semibold text-text-main dark:text-white">{t('groups_title')}</h3>
                                </div>
                                {isScanningGroups ? (
                                    <button type="button" onClick={onStopScan} className="text-xs text-red-500 hover:underline flex items-center gap-1 min-h-[36px] px-2 font-semibold">
                                        <span className="material-symbols-outlined text-[15px] animate-spin">progress_activity</span>Dừng quét
                                    </button>
                                ) : (
                                    <button type="button" onClick={onScan} className="text-xs text-primary hover:underline flex items-center gap-1 min-h-[36px] px-2 font-semibold">
                                        <span className="material-symbols-outlined text-[15px]">refresh</span>{t('scan_groups')}
                                    </button>
                                )}
                            </div>

                            {groups.length > 0 && (
                                <div className="mb-2.5 p-2 rounded-xl bg-gray-50 dark:bg-slate-900/50 border border-gray-100 dark:border-slate-700 flex justify-between items-center">
                                    <label className="flex items-center gap-2 cursor-pointer group">
                                        <input 
                                            type="checkbox" 
                                            checked={groups.length > 0 && selectedGroups.size === groups.length}
                                            onChange={onToggleAll}
                                            className="w-4 h-4 rounded border-gray-300 text-blue-500 focus:ring-blue-500"
                                        />
                                        <span className="text-[11px] font-bold text-text-secondary group-hover:text-blue-500 transition-colors">
                                            {selectedGroups.size === groups.length ? 'Bỏ chọn tất cả' : 'Chọn tất cả nhóm'}
                                        </span>
                                    </label>
                                    <span className="text-[11px] font-semibold text-blue-600 dark:text-blue-400">{selectedGroups.size}/{groups.length}</span>
                                </div>
                            )}

                            <div className="flex-1 overflow-y-auto space-y-1 min-h-[120px] pr-0.5">
                                {groups.length === 0 ? (
                                    <div className="flex flex-col items-center justify-center h-full text-gray-400 py-6 text-center">
                                        <span className="material-symbols-outlined text-3xl mb-2 opacity-50">groups</span>
                                        <p className="text-sm font-medium mb-2">Chưa có danh sách nhóm</p>
                                        <button
                                            type="button"
                                            onClick={onScan}
                                            disabled={isScanningGroups}
                                            className="px-3.5 py-2 rounded-xl bg-blue-50 dark:bg-blue-900/30 text-blue-600 dark:text-blue-300 text-xs font-semibold hover:bg-blue-100 transition-colors"
                                        >
                                            Quét nhóm ngay
                                        </button>
                                    </div>
                                ) : (
                                    groups.map(g => (
                                        <div key={g.id} onClick={() => onToggleGroup(g.id)} className={`flex items-center gap-2 p-2 rounded-lg cursor-pointer transition-colors ${selectedGroups.has(g.id) ? 'bg-blue-50 dark:bg-blue-900/20' : 'hover:bg-gray-50 dark:hover:bg-slate-800'}`}>
                                            <input type="checkbox" checked={selectedGroups.has(g.id)} onChange={() => { }} className="w-3.5 h-3.5 text-blue-500 shrink-0" />
                                            <div className="w-7 h-7 rounded-full bg-gray-200 dark:bg-slate-700 flex-shrink-0 bg-cover bg-center" style={{ backgroundImage: g.image ? `url(${g.image})` : undefined }}></div>
                                            <span className="text-xs text-text-main dark:text-gray-200 truncate">{g.name}</span>
                                        </div>
                                    ))
                                )}
                            </div>

                            {/* Pure Native Share Footer + Delay & Live Countdown */}
                            <div className="pt-2.5 border-t border-border-light mt-2.5">
                                <div className="flex items-center justify-between gap-2 mb-2 text-[11px] text-text-secondary">
                                    <span className="flex items-center gap-1 font-medium">
                                        <span className="material-symbols-outlined text-[14px] text-purple-500">timer</span>
                                        Nghỉ giữa mỗi nhóm:
                                    </span>
                                    <div className="flex items-center gap-1">
                                        <input
                                            type="number"
                                            min="3"
                                            max="300"
                                            value={shareDelayMin}
                                            onChange={(e) => setShareDelayMin(Math.max(3, parseInt(e.target.value, 10) || 3))}
                                            disabled={isSharing}
                                            className="w-12 px-1.5 py-0.5 text-center text-xs font-semibold rounded-lg border border-gray-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-text-main dark:text-white"
                                        />
                                        <span className="text-text-tertiary">–</span>
                                        <input
                                            type="number"
                                            min="3"
                                            max="600"
                                            value={shareDelayMax}
                                            onChange={(e) => setShareDelayMax(Math.max(shareDelayMin || 3, parseInt(e.target.value, 10) || 10))}
                                            disabled={isSharing}
                                            className="w-12 px-1.5 py-0.5 text-center text-xs font-semibold rounded-lg border border-gray-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-text-main dark:text-white"
                                        />
                                        <span className="text-text-tertiary">giây</span>
                                    </div>
                                </div>

                                {shareCountdown && shareCountdown.current > 0 && (
                                    <div className="mb-2.5 p-2.5 rounded-xl bg-amber-50 dark:bg-amber-950/30 border border-amber-200 dark:border-amber-800/60">
                                        <div className="flex items-center justify-between gap-2 text-xs font-bold text-amber-700 dark:text-amber-300 mb-1">
                                            <span className="flex items-center gap-1.5 truncate">
                                                <span className="material-symbols-outlined text-[15px] animate-pulse">hourglass_top</span>
                                                <span className="truncate">Tiếp theo: {shareCountdown.nextGroupName || 'Nhóm kế tiếp'}</span>
                                            </span>
                                            <span className="font-mono text-sm shrink-0 text-amber-800 dark:text-amber-200">{shareCountdown.current}s</span>
                                        </div>
                                        <div className="w-full h-1.5 bg-amber-200/70 dark:bg-amber-900/50 rounded-full overflow-hidden">
                                            <div
                                                className="h-full bg-amber-500 rounded-full transition-all duration-1000 ease-linear"
                                                style={{ width: `${Math.max(4, Math.round((shareCountdown.current / Math.max(1, shareCountdown.total)) * 100))}%` }}
                                            />
                                        </div>
                                    </div>
                                )}

                                <p className="text-[11px] text-text-tertiary mb-2 leading-relaxed">
                                    Chia sẻ trực tiếp bài gốc từ Page vào nhóm (không chèn chữ hay link thô — giữ nguyên ảnh & nội dung bài gốc).
                                </p>
                                <div className="flex justify-between text-xs text-text-secondary mb-2">
                                    <span>{selectedPosts.size} bài • {selectedGroups.size} nhóm</span>
                                    {selectedPosts.size > 0 && selectedGroups.size > 0 && (
                                        <span className="font-semibold text-purple-600 dark:text-purple-400">Tổng {selectedPosts.size * selectedGroups.size} lượt</span>
                                    )}
                                </div>
                                {isSharing ? (
                                    <div className="flex gap-2">
                                        <button
                                            type="button"
                                            disabled
                                            className="flex-1 bg-gradient-to-r from-purple-500 to-pink-500 opacity-90 text-white font-semibold py-2.5 px-3 rounded-xl shadow-lg flex justify-center items-center gap-2 text-sm"
                                        >
                                            <span className="material-symbols-outlined text-[18px] animate-spin">progress_activity</span>
                                            <span>{shareCountdown && shareCountdown.current > 0 ? `Chờ ${shareCountdown.current}s...` : t('sharing')}</span>
                                        </button>
                                        <button
                                            type="button"
                                            onClick={onStopShare}
                                            className="px-3.5 py-2.5 rounded-xl bg-rose-500 hover:bg-rose-600 text-white font-semibold shadow-lg flex items-center gap-1 text-sm shrink-0 transition-colors"
                                        >
                                            <span className="material-symbols-outlined text-[18px]">stop_circle</span>
                                            <span>Dừng</span>
                                        </button>
                                    </div>
                                ) : (
                                    <button
                                        type="button"
                                        onClick={onSharePosts}
                                        disabled={selectedPosts.size === 0 || selectedGroups.size === 0}
                                        className="w-full bg-gradient-to-r from-purple-500 to-pink-500 hover:from-purple-600 hover:to-pink-600 disabled:from-gray-400 disabled:to-gray-400 text-white font-semibold py-3 px-4 rounded-xl shadow-lg transition-all flex justify-center items-center gap-2 text-sm"
                                    >
                                        <span>{t('share_selected')}</span>
                                        <span className="material-symbols-outlined text-[18px]">share</span>
                                    </button>
                                )}
                            </div>
                        </div>
                    </div>
                    <ProgressLog
                        logs={logs}
                        progress={progress}
                        t={t}
                        isPosting={isSharing}
                        postingCountdown={shareCountdown}
                        onStopPost={onStopShare}
                        successItems={successItems}
                        isCheckingStatus={isCheckingStatus}
                        checkProgress={checkProgress}
                        onCheckAllStatus={onCheckAllStatus}
                        onCheckSingleStatus={onCheckSingleStatus}
                        onStopCheckStatus={onStopCheckStatus}
                        onClearSuccessItems={onClearSuccessItems}
                        collections={collections}
                        onSaveLiveGroupsCollection={onSaveLiveGroupsCollection}
                    />
                </>
            );
        }
        function SetupWizard({
            t,
            extensionStatus,
            googleUser,
            onGoogleLogin,
            subscription,
            fbUser,
            onFBConnect,
            groups,
            onScanGroups,
            isScanningGroups,
            setActivePage,
            onEnterPreview
        }) {
            const { showToast } = useContext(AppContext) || {};
            const [isRechecking, setIsRechecking] = useState(false);
            const [isDownloading, setIsDownloading] = useState(false);
            const [downloadError, setDownloadError] = useState('');
            const [downloadSuccess, setDownloadSuccess] = useState('');
            const [showGuide, setShowGuide] = useState(false);
            const [recheckFailed, setRecheckFailed] = useState(false);
            const [copiedExtUrl, setCopiedExtUrl] = useState(false);

            useEffect(() => {
                const params = new URLSearchParams(window.location.search);
                if (params.get('recheck') === '1') {
                    // Clean query parameter without triggering another reload
                    params.delete('recheck');
                    const cleanUrl = window.location.pathname + (params.toString() ? '?' + params.toString() : '');
                    window.history.replaceState({}, '', cleanUrl);
                    const timer = setTimeout(() => {
                        if (!document.documentElement?.dataset?.fbToolInstalled && !storage.get('extension_status', false)) {
                            setRecheckFailed(true);
                            setShowGuide(true);
                        }
                    }, 900);
                    return () => clearTimeout(timer);
                }
            }, []);

            const steps = [
                { id: 'login', title: t('step_login'), icon: 'person', done: !!googleUser },
                { id: 'extension', title: t('step_extension'), icon: 'extension', done: !!extensionStatus },
                { id: 'facebook', title: t('step_facebook'), icon: 'link', done: !!fbUser },
            ];

            const currentIdx = steps.findIndex(s => !s.done);
            const activeStep = currentIdx === -1 ? steps.length : currentIdx;

            const handleRecheck = () => {
                setIsRechecking(true);
                setRecheckFailed(false);
                window.postMessage({ type: 'CHECK_EXTENSION' }, '*');

                setTimeout(() => {
                    if (document.documentElement?.dataset?.fbToolInstalled || storage.get('extension_status', false)) {
                        setIsRechecking(false);
                        return;
                    }
                    // Chrome does not inject newly loaded extensions into already-open tabs until reload
                    const url = new URL(window.location.href);
                    if (url.searchParams.get('recheck') !== '1') {
                        url.searchParams.set('recheck', '1');
                        window.location.href = url.toString();
                    } else {
                        setIsRechecking(false);
                        setRecheckFailed(true);
                        setShowGuide(true);
                    }
                }, 650);
            };

            const copyChromeExtUrl = () => {
                const target = 'chrome://extensions';
                const done = () => {
                    setCopiedExtUrl(true);
                    setTimeout(() => setCopiedExtUrl(false), 2000);
                };
                if (navigator.clipboard && navigator.clipboard.writeText) {
                    navigator.clipboard.writeText(target).then(done).catch(done);
                } else {
                    done();
                }
            };

            // Smart verified ZIP download: prevents Chrome/AI Studio iframe or Vercel 500 text from corrupting .zip
            const handleDownloadExtension = async () => {
                if (isDownloading) return;
                setIsDownloading(true);
                setDownloadError('');
                setDownloadSuccess('');

                try {
                    const { filename, kb } = await downloadExtensionZip('4.3');
                    const successMsg = `Đã tải ${filename} hợp lệ (${kb} KB). Giải nén thư mục fb-tool-ext-v4.3 rồi cài vào chrome://extensions.`;
                    setDownloadSuccess(successMsg);
                    if (showToast) {
                        showToast(successMsg, 'success');
                    }
                } catch (err) {
                    const msg = (err && err.message) ? err.message : 'Không thể tải gói Extension hợp lệ. Vui lòng thử lại.';
                    setDownloadError(msg);
                    if (showToast) showToast(msg, 'error');
                } finally {
                    setIsDownloading(false);
                }
            };

            return (
                <div className="flex flex-col items-center justify-center min-h-[80dvh] animate-fade-in px-3.5 sm:px-4 py-6 sm:py-10 w-full">
                    <div className="w-full max-w-2xl bg-white dark:bg-slate-800 rounded-3xl sm:rounded-[32px] p-5 sm:p-8 md:p-12 shadow-card ring-1 ring-border-light/50 relative overflow-hidden">
                        {/* Decorative background */}
                        <div className="absolute -top-24 -right-24 w-48 h-48 bg-primary/5 rounded-full blur-3xl"></div>
                        <div className="absolute -bottom-24 -left-24 w-48 h-48 bg-purple-500/5 rounded-full blur-3xl"></div>

                        <div className="relative z-10">
                            <div className="text-center mb-6 sm:mb-10">
                                <h1 className="text-2xl sm:text-3xl font-black text-text-main dark:text-white mb-2">{t('onboarding_title')}</h1>
                                <p className="text-sm sm:text-base text-text-secondary">{t('onboarding_subtitle')}</p>
                            </div>

                            <div className="space-y-3 sm:space-y-4 mb-6 sm:mb-10">
                                {steps.map((step, idx) => (
                                    <div key={step.id} className={`flex items-center gap-4 p-4 rounded-2xl border-2 transition-all ${idx === activeStep ? 'border-primary bg-primary/5 shadow-sm' : step.done ? 'border-emerald-100 dark:border-emerald-900/30 bg-emerald-50/30 dark:bg-emerald-900/10' : 'border-gray-100 dark:border-slate-700 opacity-60'}`}>
                                        <div className={`w-12 h-12 rounded-xl flex items-center justify-center shrink-0 ${step.done ? 'bg-emerald-500 text-white' : idx === activeStep ? 'bg-primary text-white shadow-lg shadow-primary/30' : 'bg-gray-100 dark:bg-slate-700 text-gray-400'}`}>
                                            <span className="material-symbols-outlined">{step.done ? 'check' : step.icon}</span>
                                        </div>
                                        <div className="flex-1">
                                            <h3 className={`font-bold ${idx === activeStep ? 'text-primary' : step.done ? 'text-emerald-600 dark:text-emerald-400' : 'text-text-tertiary'}`}>{step.title}</h3>
                                            <p className="text-xs text-text-tertiary">
                                                {step.done ? t('toast_success') : idx === activeStep ? 'Cần thực hiện ngay' : 'Đang chờ...'}
                                            </p>
                                        </div>
                                        {idx === activeStep && (
                                            <div className="animate-bounce-h">
                                                <span className="material-symbols-outlined text-primary">arrow_forward</span>
                                            </div>
                                        )}
                                    </div>
                                ))}
                            </div>

                            <div className="flex flex-col items-center gap-4">
                                {/* Extension Download */}
                                {activeStep < steps.length && steps[activeStep].id === 'extension' && (
                                    <div className="w-full">
                                        {window.location.protocol === 'file:' && (
                                            <div className="mb-4 p-4 bg-amber-50 dark:bg-amber-950/20 border border-amber-200 dark:border-amber-800/50 rounded-2xl animate-fade-in">
                                                <div className="flex items-start gap-3">
                                                    <span className="material-symbols-outlined text-amber-600 shrink-0 mt-0.5">warning</span>
                                                    <div>
                                                        <h4 className="font-bold text-amber-800 dark:text-amber-400 text-sm mb-1">
                                                            Lưu ý khi mở ứng dụng từ tệp cục bộ (file://)
                                                        </h4>
                                                        <div className="text-xs text-amber-700 dark:text-amber-300 leading-relaxed space-y-1.5">
                                                            <p>Để Extension có thể nhận diện được ứng dụng khi chạy bằng tệp cục bộ, bạn cần thực hiện:</p>
                                                            <div className="pl-2 space-y-1 font-medium">
                                                                <div>1. Mở trang quản lý tiện ích: <code className="bg-amber-100 dark:bg-amber-900/40 px-1.5 py-0.5 rounded font-mono text-[11px] select-all">chrome://extensions</code></div>
                                                                <div>2. Tìm thẻ của extension <strong>FB Multi-Post Tool</strong> và nhấn vào nút <strong>Chi tiết (Details)</strong>.</div>
                                                                <div>3. Tìm và bật chức năng <strong>"Cho phép truy cập vào các URL của tệp" (Allow access to file URLs)</strong>.</div>
                                                                <div>4. Tải lại trang này (F5) và nhấn <strong>Kiểm tra lại</strong>.</div>
                                                            </div>
                                                        </div>
                                                    </div>
                                                </div>
                                            </div>
                                        )}
                                        <div className="bg-gradient-to-br from-indigo-50 to-purple-50 dark:from-indigo-950/30 dark:to-purple-950/30 rounded-2xl p-6 border border-indigo-100 dark:border-indigo-800/50 mb-4">
                                            <div className="flex items-start gap-4 mb-5">
                                                <div className="w-14 h-14 bg-gradient-to-br from-primary to-indigo-600 rounded-2xl flex items-center justify-center shadow-lg shadow-primary/30 shrink-0">
                                                    <span className="material-symbols-outlined text-white text-[28px]">extension</span>
                                                </div>
                                                <div>
                                                    <h3 className="text-lg font-bold text-text-main dark:text-white mb-1">{t('ext_download_title')}</h3>
                                                    <p className="text-sm text-text-secondary leading-relaxed">{t('ext_download_desc')}</p>
                                                </div>
                                            </div>

                                            <div className="flex flex-col sm:flex-row gap-3">
                                                <button
                                                    type="button"
                                                    onClick={handleDownloadExtension}
                                                    disabled={isDownloading}
                                                    className="flex-1 flex items-center justify-center gap-2 px-4 sm:px-6 py-3.5 sm:py-4 bg-gradient-to-r from-primary to-indigo-600 text-white rounded-xl font-bold shadow-xl shadow-primary/30 hover:from-primary-hover hover:to-indigo-700 transition-all active:scale-95 disabled:opacity-60 text-sm sm:text-base whitespace-nowrap"
                                                >
                                                    <span className={`material-symbols-outlined text-[20px] shrink-0 ${isDownloading ? 'animate-spin' : ''}`}>
                                                        {isDownloading ? 'progress_activity' : 'download'}
                                                    </span>
                                                    <span>{isDownloading ? 'Đang kiểm tra & tải...' : t('ext_download_btn')}</span>
                                                    {!isDownloading && (
                                                        <span className="text-[11px] font-mono bg-white/20 px-1.5 py-0.5 rounded shrink-0">v4.3</span>
                                                    )}
                                                </button>
                                                <button
                                                    type="button"
                                                    onClick={handleRecheck}
                                                    disabled={isRechecking}
                                                    className="flex items-center justify-center gap-2 px-4 sm:px-6 py-3.5 sm:py-4 bg-white dark:bg-slate-900 border-2 border-primary/30 text-primary rounded-xl font-bold hover:bg-primary/5 transition-all active:scale-95 disabled:opacity-50 text-sm sm:text-base whitespace-nowrap"
                                                >
                                                    <span className={`material-symbols-outlined text-[20px] shrink-0 ${isRechecking ? 'animate-spin' : ''}`}>
                                                        {isRechecking ? 'progress_activity' : 'refresh'}
                                                    </span>
                                                    {isRechecking ? t('ext_download_checking') : t('ext_download_recheck')}
                                                </button>
                                            </div>

                                            {downloadSuccess && (
                                                <div className="mt-4 p-3.5 rounded-xl bg-emerald-50 dark:bg-emerald-950/30 border border-emerald-200 dark:border-emerald-800/60 text-xs text-emerald-800 dark:text-emerald-300 flex items-start gap-2 animate-fade-in">
                                                    <span className="material-symbols-outlined text-[18px] shrink-0 mt-0.5">check_circle</span>
                                                    <span>{downloadSuccess}</span>
                                                </div>
                                            )}

                                            {downloadError && (
                                                <div className="mt-4 p-3.5 rounded-xl bg-red-50 dark:bg-red-950/30 border border-red-200 dark:border-red-800/60 text-xs text-red-700 dark:text-red-300 flex items-start gap-2 animate-fade-in">
                                                    <span className="material-symbols-outlined text-[18px] shrink-0 mt-0.5">error</span>
                                                    <span>{downloadError}</span>
                                                </div>
                                            )}

                                            {recheckFailed && (
                                                <div className="mt-4 p-4 rounded-xl bg-amber-50 dark:bg-amber-950/30 border border-amber-200 dark:border-amber-800/60 text-xs text-amber-900 dark:text-amber-200 space-y-2 animate-fade-in">
                                                    <div className="flex items-center gap-2 font-bold">
                                                        <span className="material-symbols-outlined text-amber-600 dark:text-amber-400 text-[18px]">info</span>
                                                        <span>Chưa nhận diện được Extension trên trang này</span>
                                                    </div>
                                                    <ul className="list-disc pl-5 space-y-1 text-amber-800/90 dark:text-amber-300/90 leading-relaxed">
                                                        <li>File <code className="font-mono bg-amber-100 dark:bg-amber-900/40 px-1 rounded">.zip</code> tải về máy chưa tự cài — bạn cần <strong>giải nén</strong>, mở <code className="font-mono bg-amber-100 dark:bg-amber-900/40 px-1 rounded">chrome://extensions</code>, bật <strong>Chế độ nhà phát triển</strong> và chọn <strong>Tải tiện ích đã giải nén</strong>.</li>
                                                        <li>Nếu trước đó đã cài bản cũ (<strong>v2.0</strong>), hãy tải lại bản <strong>v2.1</strong> mới nhất (đã hỗ trợ khung xem trước &amp; mọi tên miền Vercel), giải nén đè rồi bấm nút <strong>Tải lại (↻)</strong> trên thẻ Extension.</li>
                                                    </ul>
                                                </div>
                                            )}
                                        </div>

                                        {/* Installation Guide */}
                                        <button
                                            onClick={() => setShowGuide(!showGuide)}
                                            className="w-full flex items-center justify-between px-4 py-3 text-sm text-primary font-semibold hover:bg-primary/5 rounded-xl transition-all"
                                        >
                                            <div className="flex items-center gap-2">
                                                <span className="material-symbols-outlined text-[18px]">help</span>
                                                {t('ext_guide_title')}
                                            </div>
                                            <span className={`material-symbols-outlined text-[18px] transition-transform ${showGuide ? 'rotate-180' : ''}`}>expand_more</span>
                                        </button>

                                        {showGuide && (
                                            <div className="bg-white dark:bg-slate-900 rounded-xl p-5 border border-border-light dark:border-slate-700 mt-2 space-y-3 animate-fade-in">
                                                {[t('ext_guide_step1'), t('ext_guide_step2'), t('ext_guide_step3'), t('ext_guide_step4'), t('ext_guide_step5'), t('ext_guide_step6')].map((step, i) => (
                                                    <div key={i} className="flex items-start gap-3">
                                                        <div className="w-7 h-7 rounded-full bg-primary/10 text-primary flex items-center justify-center text-xs font-bold shrink-0 mt-0.5">
                                                            {i + 1}
                                                        </div>
                                                        <p className="text-sm text-text-main dark:text-gray-300 pt-1">{step}</p>
                                                    </div>
                                                ))}
                                                <div className="mt-4 p-3 bg-amber-50 dark:bg-amber-900/20 border border-amber-200 dark:border-amber-800/50 rounded-lg flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                                                    <div className="flex items-start gap-2">
                                                        <span className="material-symbols-outlined text-amber-600 text-[16px] mt-0.5">warning</span>
                                                        <p className="text-xs text-amber-800 dark:text-amber-300">Chrome không cho phép mở trực tiếp link nội bộ. Hãy sao chép <code className="bg-amber-100 dark:bg-amber-800/30 px-1.5 py-0.5 rounded font-mono text-[11px]">chrome://extensions</code> và dán vào thanh địa chỉ.</p>
                                                    </div>
                                                    <button
                                                        type="button"
                                                        onClick={copyChromeExtUrl}
                                                        className="shrink-0 px-3 py-1.5 rounded-lg bg-amber-500 hover:bg-amber-600 text-white font-bold text-xs transition-colors flex items-center justify-center gap-1"
                                                    >
                                                        <span className="material-symbols-outlined text-[14px]">{copiedExtUrl ? 'check' : 'content_copy'}</span>
                                                        {copiedExtUrl ? 'Đã chép' : 'Sao chép'}
                                                    </button>
                                                </div>
                                            </div>
                                        )}
                                    </div>
                                )}

                                {/* Google Login */}
                                {activeStep < steps.length && steps[activeStep].id === 'login' && (
                                    <button onClick={onGoogleLogin} className="w-full md:w-auto px-5 sm:px-8 py-3.5 sm:py-4 min-h-[48px] bg-white dark:bg-slate-900 border border-gray-200 dark:border-slate-700 text-text-main dark:text-white rounded-2xl font-bold shadow-lg hover:shadow-xl hover:bg-gray-50 dark:hover:bg-slate-800 transition-all flex items-center justify-center gap-3 sm:gap-4 active:scale-95 group">
                                        <div className="w-7 h-7 sm:w-8 sm:h-8 bg-white rounded-full flex items-center justify-center shadow-sm border border-gray-100 p-1.5 flex-shrink-0">
                                            <img src="https://www.gstatic.com/firebasejs/ui/2.0.0/images/auth/google.svg" className="w-full h-full" />
                                        </div>
                                        <span className="text-sm sm:text-lg whitespace-nowrap">{t('sub_login_google')}</span>
                                        <span className="material-symbols-outlined text-gray-400 group-hover:text-primary transition-colors flex-shrink-0">arrow_forward</span>
                                    </button>
                                )}

                                {/* Facebook Connect */}
                                {activeStep < steps.length && steps[activeStep].id === 'facebook' && (
                                    <button onClick={onFBConnect} className="w-full md:w-auto px-5 sm:px-8 py-3.5 sm:py-4 min-h-[48px] bg-[#1877F2] text-white rounded-2xl font-bold shadow-xl shadow-blue-500/30 hover:bg-[#166fe5] hover:shadow-blue-500/40 transition-all flex items-center justify-center gap-3 sm:gap-4 active:scale-95 group">
                                        <div className="w-7 h-7 sm:w-8 sm:h-8 bg-white/20 rounded-full flex items-center justify-center p-1.5 flex-shrink-0">
                                            <span className="material-symbols-outlined text-white">link</span>
                                        </div>
                                        <span className="text-sm sm:text-lg whitespace-nowrap">{t('btn_connect_fb')}</span>
                                        <span className="material-symbols-outlined text-white/50 group-hover:text-white transition-colors flex-shrink-0">arrow_forward</span>
                                    </button>
                                )}

                                {/* All steps complete */}
                                {activeStep === steps.length && (
                                    <div className="text-center py-4 w-full">
                                        <p className="font-bold text-emerald-600 mb-4 text-lg">🎉 {t('step_done')}!</p>
                                        <button onClick={() => setActivePage('post')} className="w-full sm:w-auto px-8 sm:px-10 py-3.5 sm:py-4 min-h-[48px] bg-gradient-to-r from-emerald-500 to-teal-600 text-white rounded-2xl font-bold shadow-xl shadow-emerald-500/30 hover:from-emerald-600 hover:to-teal-700 transition-all active:scale-95 flex items-center justify-center gap-3 mx-auto">
                                            <span className="material-symbols-outlined">rocket_launch</span>
                                            {t('btn_start_now')}
                                        </button>
                                    </div>
                                )}

                                {/* Preview / Bypass option when testing or configuring without Extension */}
                                {onEnterPreview && activeStep < steps.length && (
                                    <div className="w-full pt-4 mt-2 border-t border-gray-100 dark:border-slate-700/80 flex flex-col sm:flex-row items-center justify-between gap-3">
                                        <p className="text-xs text-text-secondary text-center sm:text-left leading-relaxed">
                                            Chưa cài Extension? Bạn vẫn có thể vào giao diện để soạn bài, dùng AI Gemini &amp; kiểm thử.
                                        </p>
                                        <button
                                            type="button"
                                            onClick={onEnterPreview}
                                            className="w-full sm:w-auto shrink-0 px-5 py-3 sm:py-2.5 min-h-[44px] sm:min-h-0 bg-slate-100 dark:bg-slate-700 hover:bg-slate-200 dark:hover:bg-slate-600 text-text-main dark:text-white rounded-xl font-bold text-xs transition-all flex items-center justify-center gap-1.5"
                                        >
                                            <span className="material-symbols-outlined text-[16px]">dashboard</span>
                                            Vào bảng điều khiển ngay
                                        </button>
                                    </div>
                                )}
                            </div>
                        </div>
                    </div>
                </div>
            );
        }

        function SubscriptionPage({ t, googleUser, userRole, subscription, onGoogleLogin, onGoogleLogout, onSelectPlan, getSubscriptionDaysLeft, isSubscriptionActive }) {
            const isAdminLifetime = userRole === 'admin';
            const plans = [
                { id: 'free', name: t('sub_free'), price: '0đ', features: t('sub_features_free').split('|'), color: 'bg-slate-500' },
                { id: 'pro', name: t('sub_pro'), price: '199.000đ', features: t('sub_features_pro').split('|'), color: 'bg-primary', popular: true },
                { id: 'enterprise', name: t('sub_enterprise'), price: '499.000đ', features: t('sub_features_ent').split('|'), color: 'bg-purple-600' }
            ];

            return (
                <div className="animate-fade-in">
                    <div className="mb-5 sm:mb-8 text-center">
                        <h1 className="text-2xl sm:text-3xl font-bold text-text-main dark:text-white mb-1.5 sm:mb-2">{t('sub_title')}</h1>
                        <p className="text-sm sm:text-base text-text-secondary">{t('sub_desc')}</p>
                    </div>

                    {!googleUser ? (
                        <div className="max-w-md mx-auto bg-white dark:bg-slate-800 rounded-2xl sm:rounded-3xl p-6 sm:p-8 shadow-card ring-1 ring-border-light/50 text-center mb-10 sm:mb-12">
                            <div className="w-16 h-16 bg-blue-50 dark:bg-blue-900/30 rounded-full flex items-center justify-center mx-auto mb-4">
                                <span className="material-symbols-outlined text-3xl text-primary">account_circle</span>
                            </div>
                            <h2 className="text-xl font-bold text-text-main dark:text-white mb-2">{t('sub_login_google')}</h2>
                            <p className="text-text-secondary mb-6">{t('sub_login_google_desc')}</p>
                            <button onClick={onGoogleLogin} className="w-full min-h-[48px] flex items-center justify-center gap-2 bg-white dark:bg-slate-900 border border-gray-300 dark:border-slate-600 py-3 rounded-xl font-semibold hover:bg-gray-50 dark:hover:bg-slate-800 transition-all shadow-sm">
                                <img src="https://www.gstatic.com/firebasejs/ui/2.0.0/images/auth/google.svg" className="w-5 h-5" alt="Google" />
                                <span>{t('sub_login_google')}</span>
                            </button>
                        </div>
                    ) : (
                        <div className="grid grid-cols-1 md:grid-cols-3 gap-5 sm:gap-8 mb-8 sm:mb-12">
                            {(() => {
                                const activeVisualPlan = isAdminLifetime ? 'pro' : (isSubscriptionActive() ? subscription.plan : 'free');
                                return plans.map(plan => (
                                    <div key={plan.id} className={`relative bg-white dark:bg-slate-800 rounded-2xl sm:rounded-3xl p-5 sm:p-8 shadow-card ring-1 ring-border-light/50 flex flex-col transition-all hover:shadow-soft hover:scale-[1.01] ${plan.popular ? 'ring-2 ring-primary shadow-glow' : ''}`}>
                                        {plan.popular && (
                                            <span className="absolute -top-3 left-1/2 -translate-x-1/2 bg-primary text-white text-[10px] font-bold uppercase tracking-widest px-3 py-1 rounded-full shadow-lg">Most Popular</span>
                                        )}
                                        <div className="mb-6">
                                            <h3 className="text-xl font-bold text-text-main dark:text-white mb-1">{plan.name}</h3>
                                            <div className="flex items-baseline gap-1">
                                                <span className="text-3xl font-black text-text-main dark:text-white">{plan.price}</span>
                                                <span className="text-text-secondary text-sm">/{t('sub_month')}</span>
                                            </div>
                                        </div>
                                        <ul className="space-y-4 mb-8 flex-1">
                                            {plan.features.map((feature, i) => (
                                                <li key={i} className="flex items-start gap-3 text-sm text-text-secondary">
                                                    <span className="material-symbols-outlined text-emerald-500 text-[18px]">check_circle</span>
                                                    <span>{feature}</span>
                                                </li>
                                            ))}
                                        </ul>
                                        {activeVisualPlan === plan.id ? (
                                            <button disabled className="w-full py-3 rounded-xl font-bold bg-emerald-100 text-emerald-700 dark:bg-emerald-900/30 dark:text-emerald-400 flex items-center justify-center gap-2">
                                                <span className="material-symbols-outlined text-[18px]">verified</span>
                                                {isAdminLifetime && plan.id === 'pro' ? 'Admin Pro · Vĩnh viễn' : t('sub_current_plan')}
                                            </button>
                                        ) : isAdminLifetime ? (
                                            <button disabled className="w-full py-3 rounded-xl font-semibold bg-slate-100 text-slate-500 dark:bg-slate-700/60 dark:text-slate-400 cursor-not-allowed">
                                                Tài khoản Admin mặc định Pro
                                            </button>
                                        ) : (
                                            <button onClick={() => onSelectPlan(plan.id)} className={`w-full py-3 rounded-xl font-bold text-white transition-all shadow-lg active:scale-95 ${plan.color}`}>
                                                {plan.id === 'enterprise' ? t('sub_contact') : t('sub_upgrade')}
                                            </button>
                                        )}
                                    </div>
                                ));
                            })()}
                        </div>
                    )}

                    {googleUser && (isAdminLifetime || subscription.plan !== 'free') && (
                        <div className="bg-white dark:bg-slate-800 rounded-3xl p-8 shadow-card ring-1 ring-border-light/50 mb-12">
                            <div className="flex flex-col md:flex-row justify-between items-start md:items-center gap-6 mb-8">
                                <div>
                                    <h2 className="text-2xl font-bold text-text-main dark:text-white mb-1">{t('sub_plan_info')}</h2>
                                    <div className="flex flex-wrap items-center gap-3">
                                        <span className={`px-3 py-1 rounded-full text-xs font-bold uppercase tracking-wider ${isSubscriptionActive() ? 'bg-emerald-100 text-emerald-700 dark:bg-emerald-900/30 dark:text-emerald-400' : 'bg-red-100 text-red-700'}`}>
                                            {isAdminLifetime ? 'Admin Pro · Vĩnh viễn' : (isSubscriptionActive() ? t('sub_active') : t('sub_expired'))}
                                        </span>
                                        {isAdminLifetime ? (
                                            <span className="text-text-secondary text-sm">Thời hạn: <b className="text-emerald-600 dark:text-emerald-400">Không giới hạn (Không cần gia hạn)</b></span>
                                        ) : (
                                            <span className="text-text-secondary text-sm">{t('sub_expire_date')}: <b>{subscription.expiresAt ? new Date(subscription.expiresAt).toLocaleDateString('vi-VN') : '—'}</b></span>
                                        )}
                                    </div>
                                </div>
                                {!isAdminLifetime && (
                                    <button onClick={() => onSelectPlan(subscription.plan)} className="px-6 py-2.5 bg-amber-500 hover:bg-amber-600 text-white rounded-xl font-bold shadow-lg shadow-amber-500/20 transition-all active:scale-95">
                                        {t('sub_renew')}
                                    </button>
                                )}
                            </div>

                            <div className="border-t border-border-light pt-8">
                                <h3 className="text-lg font-bold text-text-main dark:text-white mb-4">{t('sub_history')}</h3>
                                <div className="overflow-x-auto">
                                    <table className="w-full text-left text-sm">
                                        <thead>
                                            <tr className="text-text-secondary uppercase text-[10px] tracking-widest border-b border-border-light">
                                                <th className="pb-3 px-2">ID</th>
                                                <th className="pb-3 px-2">Gói</th>
                                                <th className="pb-3 px-2">Thời gian</th>
                                                <th className="pb-3 px-2">Ngày</th>
                                                <th className="pb-3 px-2 text-right">Trạng thái</th>
                                            </tr>
                                        </thead>
                                        <tbody className="divide-y divide-border-light/50">
                                            {(subscription.history && subscription.history.length > 0) ? subscription.history.map(item => (
                                                <tr key={item.id} className="text-text-main dark:text-gray-300">
                                                    <td className="py-4 px-2 font-mono text-xs">{item.id}</td>
                                                    <td className="py-4 px-2 font-bold uppercase">{item.plan}</td>
                                                    <td className="py-4 px-2">{item.months} {t('sub_month')}</td>
                                                    <td className="py-4 px-2">{new Date(item.date).toLocaleDateString('vi-VN')}</td>
                                                    <td className="py-4 px-2 text-right">
                                                        <span className={`px-2 py-0.5 rounded-full text-[10px] font-bold uppercase ${item.status === 'approved' ? 'bg-emerald-100 text-emerald-700' : 'bg-amber-100 text-amber-700'}`}>
                                                            {item.status === 'approved' ? t('sub_approved') : t('sub_pending')}
                                                        </span>
                                                    </td>
                                                </tr>
                                            )) : (
                                                <tr>
                                                    <td colSpan="5" className="py-8 text-center text-text-tertiary italic">{t('sub_no_history')}</td>
                                                </tr>
                                            )}
                                        </tbody>
                                    </table>
                                </div>
                            </div>
                        </div>
                    )}

                    {googleUser && (
                        <div className="flex justify-center">
                            <button onClick={onGoogleLogout} className="flex items-center justify-center gap-2 min-h-[44px] px-5 py-2.5 rounded-xl text-red-500 hover:bg-red-50 dark:hover:bg-red-950/20 hover:text-red-600 font-medium transition-colors">
                                <span className="material-symbols-outlined">logout</span>
                                {t('sub_logout_google')}
                            </button>
                        </div>
                    )}
                </div>
            );
        }

        function PaymentModal({ t, plan, subscription, isSubscriptionActive, onConfirm, onClose, settings }) {
            const [months, setMonths] = React.useState(1);
            const price = plan === 'pro' ? 199000 : 499000;
            const total = price * months;

            const getFriendlyBankName = (code) => {
                const map = {
                    vietcombank: 'Vietcombank (VCB)',
                    mbbank: 'MB Bank',
                    techcombank: 'Techcombank',
                    vietinbank: 'VietinBank',
                    bidv: 'BIDV',
                    acb: 'ACB',
                    agribank: 'Agribank',
                    vpbank: 'VPBank',
                    tpbank: 'TPBank',
                    sacombank: 'Sacombank',
                    vib: 'VIB',
                    shb: 'SHB',
                    hdbank: 'HDBank',
                    msb: 'MSB',
                    ocb: 'OCB'
                };
                return map[code] || code || 'Ngân hàng';
            };

            const txContent = React.useMemo(() => `AUTOP_${(plan && plan.toUpperCase())}_${Date.now().toString().slice(-6)}`, [plan]);
            const qrSrc = React.useMemo(() => {
                const baseTemplate = settings.qrTemplate || `https://img.vietqr.io/image/${settings.bankName || 'mbbank'}-${settings.bankNo || ''}-compact.png`;
                const connector = baseTemplate.includes('?') ? '&' : '?';
                return `${baseTemplate}${connector}amount=${total}&addInfo=${txContent}&accountName=${encodeURIComponent(settings.bankUser || '')}`;
            }, [settings, total, txContent]);

            return (
                <div className="fixed inset-0 z-[100] flex items-end sm:items-center justify-center p-0 sm:p-4">
                    <div className="absolute inset-0 bg-slate-900/60 backdrop-blur-sm animate-fade-in" onClick={onClose}></div>
                    <div className="relative w-full max-w-lg max-h-[92dvh] overflow-y-auto bg-white dark:bg-slate-800 rounded-t-3xl sm:rounded-[32px] shadow-2xl animate-scale-in pb-safe">
                        <div className="p-5 sm:p-8">
                            <div className="flex justify-between items-center mb-6">
                                <h2 className="text-2xl font-bold text-text-main dark:text-white">{t('sub_upgrade')} {plan && plan.toUpperCase()}</h2>
                                <button onClick={onClose} className="p-2 hover:bg-gray-100 dark:hover:bg-slate-700 rounded-full transition-colors">
                                    <span className="material-symbols-outlined">close</span>
                                </button>
                            </div>

                            <div className="bg-blue-50 dark:bg-blue-900/20 rounded-2xl p-6 border border-blue-100 dark:border-blue-800 mb-6">
                                <div className="flex justify-between items-center mb-4">
                                    <span className="text-text-secondary font-medium">Số tháng gia hạn</span>
                                    <div className="flex items-center gap-4 bg-white dark:bg-slate-900 px-3 py-1.5 rounded-xl shadow-sm border border-border-light">
                                        <button onClick={() => setMonths(m => Math.max(1, m - 1))} className="text-primary hover:bg-blue-50 dark:hover:bg-slate-800 w-8 h-8 rounded-lg flex items-center justify-center font-bold">-</button>
                                        <span className="font-black text-text-main dark:text-white w-4 text-center">{months}</span>
                                        <button onClick={() => setMonths(m => m + 1)} className="text-primary hover:bg-blue-50 dark:hover:bg-slate-800 w-8 h-8 rounded-lg flex items-center justify-center font-bold">+</button>
                                    </div>
                                </div>
                                <div className="flex justify-between items-center pt-4 border-t border-blue-100 dark:border-blue-800">
                                    <span className="text-text-secondary font-medium">Tổng cộng</span>
                                    <span className="text-2xl font-black text-primary">{total.toLocaleString('vi-VN')}đ</span>
                                </div>
                            </div>

                            <div className="space-y-4 mb-8">
                                <h3 className="font-bold text-text-main dark:text-white flex items-center gap-2">
                                    <span className="material-symbols-outlined text-primary">payments</span>
                                    {t('sub_payment_method')}
                                </h3>
                                <div className="p-5 bg-gray-50 dark:bg-slate-900/50 rounded-2xl border border-border-light">
                                    <div className="flex flex-col sm:flex-row items-center gap-4 mb-4">
                                        <div className="w-28 h-28 bg-white rounded-xl shadow-sm flex items-center justify-center p-1 border border-gray-100 flex-shrink-0">
                                            <img src={qrSrc} className="w-full h-full object-contain" alt="VietQR Code" />
                                        </div>
                                        <div className="text-center sm:text-left">
                                            <p className="text-[10px] text-text-tertiary uppercase tracking-widest font-bold">{getFriendlyBankName(settings.bankName)}</p>
                                            <p className="text-sm font-black text-text-main dark:text-white">{settings.bankUser || 'CHỦ TÀI KHOẢN'}</p>
                                            <p className="text-sm font-black text-primary">{settings.bankNo || 'SỐ TÀI KHOẢN'}</p>
                                        </div>
                                    </div>
                                    <div className="p-3 bg-white dark:bg-slate-800 rounded-xl border border-border-light text-[11px] text-text-secondary">
                                        <p className="font-bold text-text-main dark:text-white mb-1">Nội dung chuyển khoản:</p>
                                        <p className="font-mono bg-yellow-50 dark:bg-yellow-900/20 p-2 rounded border border-yellow-100 dark:border-yellow-800/50 select-all text-center font-bold text-sm tracking-wide text-primary">
                                            {txContent}
                                        </p>
                                    </div>
                                </div>
                            </div>

                            <button onClick={() => onConfirm(months)} className="w-full py-4 bg-primary hover:bg-primary-hover text-white rounded-2xl font-bold shadow-xl shadow-primary/20 transition-all active:scale-95">
                                {t('sub_confirm_payment')}
                            </button>
                        </div>
                    </div>
                </div>
            );
        }

        function ProgressLog({
            logs,
            progress,
            t,
            isPosting = false,
            postingCountdown = null,
            onStopPost,
            successItems = [],
            isCheckingStatus = false,
            checkProgress = null,
            onCheckAllStatus,
            onCheckSingleStatus,
            onStopCheckStatus,
            onClearSuccessItems,
            collections = [],
            onSaveLiveGroupsCollection,
            noTopMargin = false
        }) {
            const { showToast } = useContext(AppContext) || {};
            const logContainerRef = React.useRef(null);
            const [statusFilter, setStatusFilter] = useState('all');
            const [copiedItemId, setCopiedItemId] = useState(null);
            const [copiedAll, setCopiedAll] = useState(false);
            const [isSavingLiveCol, setIsSavingLiveCol] = useState(false);
            const [saveMode, setSaveMode] = useState('new'); // 'new' | 'merge'
            const [liveColName, setLiveColName] = useState('');
            const [mergeTargetId, setMergeTargetId] = useState('');

            const counts = useMemo(() => {
                let live = 0, pending = 0, removed = 0;
                const liveGroupKeys = new Set();
                for (const it of successItems) {
                    if (it.status === 'live') {
                        live++;
                        const key = String(it.groupId || it.groupName || it.id || '').trim();
                        if (key) liveGroupKeys.add(key);
                    }
                    else if (it.status === 'pending') pending++;
                    else if (it.status === 'removed') removed++;
                }
                return { all: successItems.length, live, liveUniqueGroups: liveGroupKeys.size, pending, removed };
            }, [successItems]);

            const openSaveLiveCollection = () => {
                if (counts.liveUniqueGroups === 0) {
                    if (showToast) {
                        showToast('Chưa có nhóm nào hiển thị ngay (không cần duyệt). Hãy chờ tự động kiểm tra hoặc bấm "Kiểm tra duyệt / gỡ" trước!', 'info');
                    }
                    return;
                }
                const now = new Date();
                const dateTag = `${String(now.getDate()).padStart(2, '0')}/${String(now.getMonth() + 1).padStart(2, '0')}`;
                setLiveColName(`Nhóm không duyệt (${dateTag})`);
                setSaveMode('new');
                if (collections.length > 0 && !mergeTargetId) {
                    setMergeTargetId(collections[0].id);
                }
                setIsSavingLiveCol((prev) => !prev);
            };

            const confirmSaveLiveCollection = () => {
                if (!onSaveLiveGroupsCollection) return;
                if (saveMode === 'merge') {
                    const targetId = mergeTargetId || (collections[0] ? collections[0].id : '');
                    if (!targetId) {
                        if (showToast) showToast('Vui lòng chọn bộ sưu tập cần gộp!', 'error');
                        return;
                    }
                    const res = onSaveLiveGroupsCollection({ mergeCollectionId: targetId });
                    if (res && res.ok) setIsSavingLiveCol(false);
                    return;
                }
                if (!liveColName.trim()) {
                    if (showToast) showToast('Vui lòng nhập tên bộ sưu tập!', 'error');
                    return;
                }
                const res = onSaveLiveGroupsCollection({ name: liveColName.trim() });
                if (res && res.ok) {
                    setIsSavingLiveCol(false);
                    setLiveColName('');
                }
            };

            const filteredItems = useMemo(() => {
                if (statusFilter === 'all') return successItems;
                return successItems.filter(it => it.status === statusFilter);
            }, [successItems, statusFilter]);

            const getStatusLabelVi = (st) => {
                if (st === 'live') return 'Đang hiển thị';
                if (st === 'pending') return 'Chờ QTV duyệt';
                if (st === 'removed') return 'Bị gỡ / Từ chối';
                if (st === 'checking') return 'Đang kiểm tra';
                if (st === 'unknown') return 'Chưa xác định';
                return 'Chưa kiểm tra';
            };

            const sanitizeLink = (link) =>
                link ? String(link).trim().replace(/\\\//g, '/').replace(/([^:]\/)\/+/g, '$1') : '';

            const copyTextReliable = async (text) => {
                try {
                    if (navigator.clipboard && navigator.clipboard.writeText) {
                        await navigator.clipboard.writeText(text);
                        return true;
                    }
                } catch (_) {}
                try {
                    const ta = document.createElement('textarea');
                    ta.value = text;
                    ta.setAttribute('readonly', '');
                    ta.style.position = 'fixed';
                    ta.style.top = '0';
                    ta.style.left = '-9999px';
                    ta.style.opacity = '0';
                    document.body.appendChild(ta);
                    ta.focus();
                    ta.select();
                    try { ta.setSelectionRange(0, 999999); } catch (_) {}
                    const ok = document.execCommand('copy');
                    document.body.removeChild(ta);
                    return ok;
                } catch (_) {
                    return false;
                }
            };

            const handleCopySingleLink = async (itemId, link) => {
                if (!link) return;
                const ok = await copyTextReliable(link);
                if (ok) {
                    setCopiedItemId(itemId);
                    setTimeout(() => setCopiedItemId((prev) => (prev === itemId ? null : prev)), 1800);
                    if (showToast) showToast('Đã sao chép link bài viết!', 'success');
                } else if (showToast) {
                    showToast('Không thể sao chép tự động, vui lòng bôi đen link để copy.', 'error');
                }
            };

            const handleCopyFilteredList = async () => {
                const list = filteredItems.length > 0 ? filteredItems : successItems;
                if (list.length === 0) return;
                const lines = list.map((it, idx) => {
                    const lnk = sanitizeLink(it.link) || '(Chưa có link)';
                    return `${idx + 1}. ${it.groupName} | ${getStatusLabelVi(it.status)} | ${lnk}`;
                });
                const ok = await copyTextReliable(lines.join('\n'));
                if (ok) {
                    setCopiedAll(true);
                    setTimeout(() => setCopiedAll(false), 1800);
                    if (showToast) showToast(`Đã sao chép ${list.length} nhóm kèm link!`, 'success');
                } else if (showToast) {
                    showToast('Không thể sao chép danh sách.', 'error');
                }
            };

            const handleExportCsv = () => {
                const list = filteredItems.length > 0 ? filteredItems : successItems;
                if (list.length === 0) return;
                const csvCell = (val) => `"${String(val ?? '').replace(/"/g, '""')}"`;
                const header = ['STT', 'Tên nhóm', 'Link bài viết', 'Trạng thái', 'Chi tiết', 'Thời gian đăng', 'Kiểm tra lúc'];
                const rows = list.map((it, idx) => [
                    idx + 1,
                    it.groupName || '',
                    sanitizeLink(it.link),
                    getStatusLabelVi(it.status),
                    it.statusDetail || '',
                    it.time || '',
                    it.checkedAt || ''
                ]);
                const csvContent = '\uFEFF' + [header, ...rows].map((row) => row.map(csvCell).join(',')).join('\r\n');
                const blob = new Blob([csvContent], { type: 'text/csv;charset=utf-8;' });
                const url = URL.createObjectURL(blob);
                const now = new Date();
                const stamp = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}_${String(now.getHours()).padStart(2, '0')}${String(now.getMinutes()).padStart(2, '0')}`;
                const suffix = statusFilter === 'live' ? '-hien-thi' : statusFilter === 'pending' ? '-cho-duyet' : statusFilter === 'removed' ? '-bi-go' : '';
                const a = document.createElement('a');
                a.href = url;
                a.download = `ket-qua-dang-nhom${suffix}-${stamp}.csv`;
                a.style.display = 'none';
                document.body.appendChild(a);
                a.click();
                document.body.removeChild(a);
                setTimeout(() => URL.revokeObjectURL(url), 5000);
                if (showToast) showToast(`Đã xuất file kết quả ${list.length} nhóm kèm link (.csv)!`, 'success');
            };

            // Auto-scroll activity logs to bottom when new logs arrive
            React.useEffect(() => {
                if (logContainerRef.current) {
                    logContainerRef.current.scrollTop = logContainerRef.current.scrollHeight;
                }
            }, [logs]);

            return (
                <div className={`${noTopMargin ? '' : 'mt-5 sm:mt-8 '}bg-card-light dark:bg-slate-800 rounded-2xl sm:rounded-3xl shadow-card ring-1 ring-border-light/50 overflow-hidden`}>
                    <div className="px-3.5 sm:px-6 py-3 sm:py-4 border-b border-border-light flex flex-wrap justify-between items-center gap-2 bg-gray-50/30 dark:bg-slate-800/50">
                        <div className="flex items-center gap-2.5 sm:gap-3">
                            <div className="p-1.5 bg-slate-100 dark:bg-slate-700 rounded-md text-slate-600 dark:text-slate-300">
                                <span className="material-symbols-outlined text-[20px]">terminal</span>
                            </div>
                            <h2 className="font-semibold text-sm sm:text-base text-text-main dark:text-white">{t('progress_title')}</h2>
                        </div>
                        <div className="flex flex-wrap items-center gap-1.5 sm:gap-3">
                            {isPosting && postingCountdown && postingCountdown.current > 0 && (
                                <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-[11px] font-bold bg-indigo-50 dark:bg-indigo-950/50 text-indigo-700 dark:text-indigo-300 border border-indigo-200 dark:border-indigo-800 tabular-nums">
                                    <span className="material-symbols-outlined text-[13px]">timer</span>
                                    {postingCountdown.current}s
                                </span>
                            )}
                            {counts.all > 0 && (
                                <div className="flex items-center gap-1 bg-emerald-50 dark:bg-emerald-900/30 px-2.5 py-1 rounded-full border border-emerald-200 dark:border-emerald-800 shadow-sm tabular-nums">
                                    <span className="material-symbols-outlined text-[14px] text-emerald-600 dark:text-emerald-400">check_circle</span>
                                    <span className="text-xs font-bold text-emerald-700 dark:text-emerald-400">{counts.all}</span>
                                    <span className="hidden sm:inline text-xs font-medium text-emerald-600 dark:text-emerald-400">thành công</span>
                                </div>
                            )}
                            <div className="flex items-center gap-1.5 bg-white dark:bg-slate-900 px-2.5 py-1 rounded-full border border-gray-200 dark:border-slate-700 shadow-sm tabular-nums">
                                <span className="text-[11px] sm:text-xs font-medium text-text-secondary">Tiến độ:</span>
                                <span className="text-xs font-bold text-primary">{progress}%</span>
                            </div>
                            {isPosting && onStopPost && (
                                <button
                                    type="button"
                                    onClick={onStopPost}
                                    className="lg:hidden inline-flex items-center gap-1 min-h-[34px] px-2.5 py-1 rounded-lg bg-rose-500 hover:bg-rose-600 text-white text-xs font-bold shadow-sm active:scale-95 transition-all"
                                >
                                    <span className="material-symbols-outlined text-[15px]">stop_circle</span>
                                    <span>Dừng</span>
                                </button>
                            )}
                        </div>
                    </div>
                    <div className="p-3.5 sm:p-6">
                        <div className="w-full bg-gray-100 dark:bg-slate-700 rounded-full h-2 mb-4 sm:mb-6 overflow-hidden border border-gray-200 dark:border-slate-600 inner-shadow">
                            <div className="bg-primary h-2 rounded-full relative overflow-hidden shadow-glow transition-all duration-300" style={{ width: `${Math.max(progress, 2)}%` }}>
                                <div className="absolute inset-0 bg-white/30 w-full h-full animate-[shimmer_2s_infinite] -skew-x-12"></div>
                            </div>
                        </div>
                        <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
                            {/* Left Column: Successful Posts / Shares + Real Approval / Removal Status Checker */}
                            <div className="flex flex-col">
                                <div className="flex flex-wrap items-center gap-2 mb-2.5">
                                    <div className="p-1 bg-emerald-100 dark:bg-emerald-900/30 rounded-md">
                                        <span className="material-symbols-outlined text-[16px] text-emerald-600 dark:text-emerald-400">link</span>
                                    </div>
                                    <h3 className="text-sm font-semibold text-text-main dark:text-white">Bài thành công &amp; Link</h3>
                                    <div className="ml-auto flex flex-wrap items-center gap-1.5">
                                        {counts.all > 0 && onSaveLiveGroupsCollection && (
                                            <button
                                                type="button"
                                                onClick={openSaveLiveCollection}
                                                title={counts.liveUniqueGroups > 0
                                                    ? `Lưu ${counts.liveUniqueGroups} nhóm đăng thành công, không cần QTV duyệt vào Bộ sưu tập nhóm`
                                                    : 'Chạy kiểm tra trạng thái để lọc các nhóm hiển thị ngay (không cần duyệt) rồi lưu thành bộ sưu tập'}
                                                className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-lg text-[11px] font-semibold transition-colors ${counts.liveUniqueGroups > 0
                                                    ? 'bg-amber-500 hover:bg-amber-600 text-white shadow-sm'
                                                    : 'bg-amber-50 dark:bg-amber-950/30 text-amber-600/70 dark:text-amber-400/70 border border-amber-200/70 dark:border-amber-800/50'}`}
                                            >
                                                <span className="material-symbols-outlined text-[14px]">star</span>
                                                <span>Lưu BST không duyệt{counts.liveUniqueGroups > 0 ? ` (${counts.liveUniqueGroups})` : ''}</span>
                                            </button>
                                        )}
                                        {counts.all > 0 && (
                                            <button
                                                type="button"
                                                onClick={handleCopyFilteredList}
                                                disabled={filteredItems.length === 0}
                                                title="Sao chép danh sách tên nhóm kèm link theo bộ lọc đang chọn"
                                                className="inline-flex items-center gap-1 px-2 py-1 rounded-lg bg-slate-100 hover:bg-slate-200 dark:bg-slate-700/70 dark:hover:bg-slate-700 text-slate-700 dark:text-slate-200 text-[11px] font-semibold disabled:opacity-40 transition-colors"
                                            >
                                                <span className="material-symbols-outlined text-[14px]">{copiedAll ? 'check' : 'content_copy'}</span>
                                                <span>{copiedAll ? 'Đã chép' : 'Chép DS'}</span>
                                            </button>
                                        )}
                                        {counts.all > 0 && (
                                            <button
                                                type="button"
                                                onClick={handleExportCsv}
                                                disabled={filteredItems.length === 0}
                                                title="Xuất file Excel/CSV danh sách các nhóm đăng thành công kèm link và trạng thái"
                                                className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white text-[11px] font-semibold disabled:opacity-40 transition-colors"
                                            >
                                                <span className="material-symbols-outlined text-[14px]">download</span>
                                                <span>Xuất kết quả</span>
                                            </button>
                                        )}
                                        {counts.all > 0 && (
                                            isCheckingStatus ? (
                                                <button
                                                    type="button"
                                                    onClick={onStopCheckStatus}
                                                    className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-rose-500 hover:bg-rose-600 text-white text-[11px] font-semibold transition-colors"
                                                >
                                                    <span className="material-symbols-outlined text-[14px] animate-spin">progress_activity</span>
                                                    <span>{checkProgress ? `${checkProgress.done}/${checkProgress.total}` : '...'} · Dừng</span>
                                                </button>
                                            ) : (
                                                <button
                                                    type="button"
                                                    onClick={onCheckAllStatus}
                                                    title="Dùng Facebook của bạn kiểm tra từng link xem đang hiển thị, chờ QTV duyệt hay đã bị gỡ"
                                                    className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-primary/10 hover:bg-primary/20 text-primary text-[11px] font-semibold transition-colors"
                                                >
                                                    <span className="material-symbols-outlined text-[14px]">fact_check</span>
                                                    <span>Kiểm tra duyệt / gỡ</span>
                                                </button>
                                            )
                                        )}
                                        {counts.all > 0 && !isCheckingStatus && onClearSuccessItems && (
                                            <button
                                                type="button"
                                                onClick={onClearSuccessItems}
                                                title="Xóa danh sách đã lưu"
                                                className="p-1 rounded-lg text-text-tertiary hover:text-rose-500 hover:bg-rose-50 dark:hover:bg-rose-950/30 transition-colors"
                                            >
                                                <span className="material-symbols-outlined text-[15px]">delete_sweep</span>
                                            </button>
                                        )}
                                    </div>
                                </div>

                                {isSavingLiveCol && counts.liveUniqueGroups > 0 && (
                                    <div className="mb-2.5 p-2.5 rounded-xl bg-amber-50/90 dark:bg-amber-950/30 border border-amber-200 dark:border-amber-800/60 space-y-2">
                                        <div className="flex flex-wrap items-center justify-between gap-2">
                                            <span className="text-[11px] font-bold text-amber-800 dark:text-amber-300 flex items-center gap-1">
                                                <span className="material-symbols-outlined text-[14px] text-amber-500">star</span>
                                                Lưu {counts.liveUniqueGroups} nhóm đăng thành công, không cần duyệt
                                            </span>
                                            {collections.length > 0 && (
                                                <div className="inline-flex rounded-lg bg-white/80 dark:bg-slate-800 p-0.5 border border-amber-200/80 dark:border-slate-700 text-[10px] font-semibold">
                                                    <button
                                                        type="button"
                                                        onClick={() => setSaveMode('new')}
                                                        className={`px-2 py-0.5 rounded-md transition-colors ${saveMode === 'new' ? 'bg-amber-500 text-white' : 'text-slate-600 dark:text-slate-300'}`}
                                                    >
                                                        Tạo mới
                                                    </button>
                                                    <button
                                                        type="button"
                                                        onClick={() => {
                                                            setSaveMode('merge');
                                                            if (!mergeTargetId && collections[0]) setMergeTargetId(collections[0].id);
                                                        }}
                                                        className={`px-2 py-0.5 rounded-md transition-colors ${saveMode === 'merge' ? 'bg-amber-500 text-white' : 'text-slate-600 dark:text-slate-300'}`}
                                                    >
                                                        Gộp vào BST có sẵn
                                                    </button>
                                                </div>
                                            )}
                                        </div>
                                        <div className="flex flex-wrap items-center gap-1.5">
                                            {saveMode === 'merge' && collections.length > 0 ? (
                                                <select
                                                    value={mergeTargetId || collections[0].id}
                                                    onChange={(e) => setMergeTargetId(e.target.value)}
                                                    className="flex-1 min-w-[160px] bg-white dark:bg-slate-900 border border-amber-200 dark:border-slate-700 rounded-lg px-2.5 py-1.5 text-xs outline-none focus:border-amber-500 text-text-main dark:text-gray-200"
                                                >
                                                    {collections.map((col) => (
                                                        <option key={col.id} value={col.id}>
                                                            ⭐ {col.name} ({(col.groupIds || []).length} nhóm)
                                                        </option>
                                                    ))}
                                                </select>
                                            ) : (
                                                <input
                                                    type="text"
                                                    value={liveColName}
                                                    onChange={(e) => setLiveColName(e.target.value)}
                                                    placeholder="Nhập tên bộ sưu tập (VD: Nhóm không duyệt)..."
                                                    onKeyDown={(e) => {
                                                        if (e.key === 'Enter') confirmSaveLiveCollection();
                                                        if (e.key === 'Escape') setIsSavingLiveCol(false);
                                                    }}
                                                    className="flex-1 min-w-[160px] bg-white dark:bg-slate-900 border border-amber-200 dark:border-slate-700 rounded-lg px-2.5 py-1.5 text-xs outline-none focus:border-amber-500 text-text-main dark:text-gray-200"
                                                />
                                            )}
                                            <button
                                                type="button"
                                                onClick={confirmSaveLiveCollection}
                                                className="px-3 py-1.5 rounded-lg bg-amber-500 hover:bg-amber-600 text-white text-xs font-bold shadow-sm transition-colors"
                                            >
                                                {saveMode === 'merge' ? 'Gộp nhóm' : 'Lưu bộ sưu tập'}
                                            </button>
                                            <button
                                                type="button"
                                                onClick={() => setIsSavingLiveCol(false)}
                                                className="px-2.5 py-1.5 rounded-lg bg-white dark:bg-slate-800 hover:bg-slate-100 dark:hover:bg-slate-700 text-text-secondary text-xs font-semibold border border-slate-200 dark:border-slate-700 transition-colors"
                                            >
                                                Hủy
                                            </button>
                                        </div>
                                    </div>
                                )}

                                {counts.all > 0 && (
                                    <div className="flex flex-wrap items-center gap-1.5 mb-2.5 text-[11px]">
                                        <button
                                            type="button"
                                            onClick={() => setStatusFilter('all')}
                                            className={`px-2 py-0.5 rounded-md font-semibold transition-colors ${statusFilter === 'all' ? 'bg-slate-800 text-white dark:bg-white dark:text-slate-900' : 'bg-slate-100 dark:bg-slate-700/60 text-slate-600 dark:text-slate-300 hover:bg-slate-200 dark:hover:bg-slate-700'}`}
                                        >
                                            Tất cả ({counts.all})
                                        </button>
                                        <button
                                            type="button"
                                            onClick={() => setStatusFilter('live')}
                                            className={`px-2 py-0.5 rounded-md font-semibold transition-colors ${statusFilter === 'live' ? 'bg-emerald-600 text-white' : 'bg-emerald-50 dark:bg-emerald-950/40 text-emerald-700 dark:text-emerald-400 hover:bg-emerald-100 dark:hover:bg-emerald-950/60'}`}
                                        >
                                            Hiển thị ({counts.live})
                                        </button>
                                        <button
                                            type="button"
                                            onClick={() => setStatusFilter('pending')}
                                            className={`px-2 py-0.5 rounded-md font-semibold transition-colors ${statusFilter === 'pending' ? 'bg-amber-500 text-white' : 'bg-amber-50 dark:bg-amber-950/40 text-amber-700 dark:text-amber-400 hover:bg-amber-100 dark:hover:bg-amber-950/60'}`}
                                        >
                                            Chờ duyệt ({counts.pending})
                                        </button>
                                        <button
                                            type="button"
                                            onClick={() => setStatusFilter('removed')}
                                            className={`px-2 py-0.5 rounded-md font-semibold transition-colors ${statusFilter === 'removed' ? 'bg-rose-600 text-white' : 'bg-rose-50 dark:bg-rose-950/40 text-rose-700 dark:text-rose-400 hover:bg-rose-100 dark:hover:bg-rose-950/60'}`}
                                        >
                                            Bị gỡ ({counts.removed})
                                        </button>
                                    </div>
                                )}

                                <div className="bg-gradient-to-b from-emerald-50/60 to-white dark:from-slate-900 dark:to-slate-900/80 rounded-xl p-3.5 h-64 overflow-y-auto border border-emerald-100 dark:border-slate-700/80 custom-scrollbar">
                                    {filteredItems.length === 0 ? (
                                        <div className="flex flex-col items-center justify-center h-full text-text-tertiary">
                                            <span className="material-symbols-outlined text-[32px] mb-2 opacity-40">hourglass_empty</span>
                                            <span className="text-xs font-medium">
                                                {counts.all === 0 ? 'Chưa có bài thành công' : 'Không có bài nào ở trạng thái này'}
                                            </span>
                                        </div>
                                    ) : (
                                        <div className="flex flex-col gap-2">
                                            {filteredItems.map((item) => {
                                                const cleanLink = sanitizeLink(item.link);
                                                const st = item.status || 'unchecked';
                                                const isLive = st === 'live';
                                                const isPending = st === 'pending';
                                                const isRemoved = st === 'removed';
                                                const isChecking = st === 'checking';
                                                const isUnknown = st === 'unknown';

                                                const cardBorder = isRemoved
                                                    ? 'border-rose-300 dark:border-rose-800/80 bg-rose-50/40 dark:bg-rose-950/20'
                                                    : isPending
                                                        ? 'border-amber-300 dark:border-amber-800/70 bg-amber-50/40 dark:bg-amber-950/20'
                                                        : isLive
                                                            ? 'border-emerald-300 dark:border-emerald-800/70 bg-white dark:bg-slate-800'
                                                            : 'border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800';

                                                const iconBg = isRemoved
                                                    ? 'bg-rose-100 dark:bg-rose-900/40 text-rose-600 dark:text-rose-400'
                                                    : isPending
                                                        ? 'bg-amber-100 dark:bg-amber-900/40 text-amber-600 dark:text-amber-400'
                                                        : isChecking
                                                            ? 'bg-blue-100 dark:bg-blue-900/40 text-blue-600 dark:text-blue-400'
                                                            : isUnknown
                                                                ? 'bg-slate-100 dark:bg-slate-700 text-slate-500 dark:text-slate-300'
                                                                : 'bg-emerald-100 dark:bg-emerald-900/40 text-emerald-600 dark:text-emerald-400';

                                                const iconName = isRemoved
                                                    ? 'block'
                                                    : isPending
                                                        ? 'hourglass_top'
                                                        : isChecking
                                                            ? 'progress_activity'
                                                            : isUnknown
                                                                ? 'help'
                                                                : 'check';

                                                const badgeText = isRemoved
                                                    ? 'Bị gỡ / Từ chối'
                                                    : isPending
                                                        ? 'Chờ QTV duyệt'
                                                        : isLive
                                                            ? 'Đang hiển thị'
                                                            : isChecking
                                                                ? 'Đang kiểm tra...'
                                                                : isUnknown
                                                                    ? 'Chưa xác định'
                                                                    : 'Chưa kiểm tra';

                                                const badgeClass = isRemoved
                                                    ? 'bg-rose-100 dark:bg-rose-900/50 text-rose-700 dark:text-rose-300'
                                                    : isPending
                                                        ? 'bg-amber-100 dark:bg-amber-900/50 text-amber-700 dark:text-amber-300'
                                                        : isLive
                                                            ? 'bg-emerald-100 dark:bg-emerald-900/50 text-emerald-700 dark:text-emerald-300'
                                                            : isChecking
                                                                ? 'bg-blue-100 dark:bg-blue-900/50 text-blue-700 dark:text-blue-300'
                                                                : 'bg-slate-100 dark:bg-slate-700 text-slate-600 dark:text-slate-300';

                                                const isCopied = copiedItemId === item.id;

                                                return (
                                                    <div key={item.id} className={`group flex items-start gap-2.5 px-3 py-2.5 rounded-lg border transition-all ${cardBorder}`}>
                                                        <div className={`flex-shrink-0 w-7 h-7 mt-0.5 rounded-full flex items-center justify-center ${iconBg}`}>
                                                            <span className={`material-symbols-outlined text-[14px] ${isChecking ? 'animate-spin' : ''}`}>{iconName}</span>
                                                        </div>
                                                        <div className="flex-1 min-w-0">
                                                            <div className="flex items-center gap-1.5 flex-wrap">
                                                                <p className="text-xs font-semibold text-text-main dark:text-gray-100 truncate max-w-[200px] sm:max-w-[240px]">{item.groupName}</p>
                                                                <span className={`text-[10px] font-bold px-1.5 py-0.5 rounded ${badgeClass}`}>{badgeText}</span>
                                                            </div>
                                                            {cleanLink ? (
                                                                <a href={cleanLink} target="_blank" rel="noopener noreferrer" className="block text-[10px] text-primary hover:underline truncate mt-0.5">
                                                                    {cleanLink}
                                                                </a>
                                                            ) : (
                                                                <p className="text-[10px] text-gray-400 truncate mt-0.5">Không có link trực tiếp</p>
                                                            )}
                                                            {(item.statusDetail || item.checkedAt) && (
                                                                <p className={`text-[10px] mt-0.5 truncate ${isRemoved ? 'text-rose-600 dark:text-rose-400' : isPending ? 'text-amber-600 dark:text-amber-400' : 'text-text-tertiary'}`}>
                                                                    {item.statusDetail}{item.checkedAt ? ` · ${item.checkedAt}` : ''}
                                                                </p>
                                                            )}
                                                        </div>
                                                        <div className="flex items-center gap-1 flex-shrink-0">
                                                            {cleanLink && (
                                                                <button
                                                                    type="button"
                                                                    onClick={() => handleCopySingleLink(item.id, cleanLink)}
                                                                    title={isCopied ? 'Đã sao chép link' : 'Sao chép link bài viết'}
                                                                    className={`min-w-[34px] min-h-[34px] sm:min-w-0 sm:min-h-0 p-1.5 sm:p-1 flex items-center justify-center rounded-md transition-colors ${isCopied ? 'text-emerald-600 bg-emerald-50 dark:bg-emerald-950/40' : 'text-text-tertiary hover:text-primary hover:bg-primary/10'}`}
                                                                >
                                                                    <span className="material-symbols-outlined text-[16px] sm:text-[15px]">{isCopied ? 'check' : 'content_copy'}</span>
                                                                </button>
                                                            )}
                                                            {cleanLink && onCheckSingleStatus && (
                                                                <button
                                                                    type="button"
                                                                    disabled={isCheckingStatus || isChecking}
                                                                    onClick={() => onCheckSingleStatus(item.id)}
                                                                    title="Kiểm tra lại trạng thái bài này"
                                                                    className="min-w-[34px] min-h-[34px] sm:min-w-0 sm:min-h-0 p-1.5 sm:p-1 flex items-center justify-center rounded-md text-text-tertiary hover:text-primary hover:bg-primary/10 disabled:opacity-40 transition-colors"
                                                                >
                                                                    <span className={`material-symbols-outlined text-[16px] sm:text-[15px] ${isChecking ? 'animate-spin' : ''}`}>refresh</span>
                                                                </button>
                                                            )}
                                                            {cleanLink && (
                                                                <a
                                                                    href={cleanLink}
                                                                    target="_blank"
                                                                    rel="noopener noreferrer"
                                                                    title="Mở bài viết trên Facebook"
                                                                    className="min-w-[34px] min-h-[34px] sm:min-w-0 sm:min-h-0 p-1.5 sm:p-1 flex items-center justify-center rounded-md text-text-tertiary hover:text-primary hover:bg-primary/10 transition-colors"
                                                                >
                                                                    <span className="material-symbols-outlined text-[16px] sm:text-[15px]">open_in_new</span>
                                                                </a>
                                                            )}
                                                        </div>
                                                    </div>
                                                );
                                            })}
                                        </div>
                                    )}
                                </div>
                                {counts.all > 0 && counts.live === 0 && counts.pending === 0 && counts.removed === 0 && (
                                    <p className="mt-1.5 text-[11px] text-text-tertiary">
                                        Mẹo: Bấm <strong>Kiểm tra duyệt / gỡ</strong> sau vài phút để xem bài nào đã hiển thị, đang chờ QTV duyệt hay đã bị gỡ.
                                    </p>
                                )}
                            </div>
                            {/* Right Column: Full Activity Log */}
                            <div className="flex flex-col">
                                <div className="flex items-center gap-2 mb-2.5 sm:mb-3">
                                    <div className="p-1 bg-slate-100 dark:bg-slate-700 rounded-md">
                                        <span className="material-symbols-outlined text-[16px] text-slate-500 dark:text-slate-400">terminal</span>
                                    </div>
                                    <h3 className="text-sm font-semibold text-text-main dark:text-white">Nhật ký hoạt động</h3>
                                    <span className="ml-auto text-[10px] font-bold text-slate-500 dark:text-slate-400 bg-slate-100 dark:bg-slate-700 px-2 py-0.5 rounded-full tabular-nums">{logs.length} dòng</span>
                                </div>
                                <div ref={logContainerRef} className="bg-[#1e293b] rounded-xl p-3 sm:p-4 h-64 sm:h-56 overflow-y-auto font-mono text-[11px] sm:text-xs shadow-inner border border-slate-700 custom-scrollbar">
                                    <div className="flex flex-col gap-2">
                                        {logs.length === 0 ? (
                                            <div className="flex items-start gap-2.5 sm:gap-3 text-slate-400 opacity-60 hover:bg-white/5 p-1 rounded transition-colors">
                                                <span className="text-slate-600 min-w-[48px] sm:min-w-[60px] select-none text-[10px] sm:text-[11px] tabular-nums">--:--:--</span>
                                                <span className="material-symbols-outlined text-[14px] mt-0.5 shrink-0">hourglass_empty</span>
                                                <span className="leading-relaxed italic">System Ready...</span>
                                            </div>
                                        ) : (
                                            logs.map((log, i) => (
                                                <div key={i} className={`flex items-start gap-1.5 sm:gap-2 p-1 rounded transition-colors hover:bg-white/5 ${log.type === 'error' ? 'text-red-400/90' : log.type === 'success' ? 'text-emerald-400/90' : log.type === 'warning' ? 'text-amber-400/90' : 'text-blue-400/90'}`}>
                                                    <span className="text-slate-500 min-w-[48px] sm:min-w-[60px] select-none text-[10px] sm:text-[11px] flex-shrink-0 tabular-nums">{log.time}</span>
                                                    <span className="material-symbols-outlined text-[14px] mt-0.5 shrink-0">{log.type === 'success' ? 'check_circle' : log.type === 'error' ? 'error' : log.type === 'warning' ? 'warning' : 'info'}</span>
                                                    <span className="leading-relaxed break-words min-w-0 flex-1">{log.message}</span>
                                                </div>
                                            ))
                                        )}
                                    </div>
                                </div>
                            </div>
                        </div>
                    </div>
                </div>
            );
        }


        function ToastItem({ toast, removeToast }) {
            const removeRef = useRef(removeToast);
            removeRef.current = removeToast;

            useEffect(() => {
                const duration = typeof toast.duration === 'number' && toast.duration > 0 ? toast.duration : 3000;
                const timer = setTimeout(() => {
                    removeRef.current(toast.id);
                }, duration + 150);
                return () => clearTimeout(timer);
            }, [toast.id, toast.duration]);

            const getToastStyles = (type) => {
                switch (type) {
                    case 'success':
                        return {
                            bg: 'bg-gradient-to-r from-emerald-500 to-teal-500',
                            icon: 'check_circle',
                            iconBg: 'bg-white/20'
                        };
                    case 'error':
                        return {
                            bg: 'bg-gradient-to-r from-red-500 to-rose-500',
                            icon: 'error',
                            iconBg: 'bg-white/20'
                        };
                    case 'warning':
                        return {
                            bg: 'bg-gradient-to-r from-amber-500 to-orange-500',
                            icon: 'warning',
                            iconBg: 'bg-white/20'
                        };
                    default:
                        return {
                            bg: 'bg-gradient-to-r from-blue-500 to-indigo-500',
                            icon: 'info',
                            iconBg: 'bg-white/20'
                        };
                }
            };

            const styles = getToastStyles(toast.type);

            return (
                <div
                    className={`relative flex items-center gap-2.5 sm:gap-3 px-3.5 py-2.5 sm:px-4 sm:py-3.5 rounded-2xl sm:rounded-3xl shadow-2xl text-white overflow-hidden transform transition-all duration-300 hover:scale-[1.02] hover:shadow-3xl animate-slide-in-right ${styles.bg}`}
                >
                    {/* Glow effect */}
                    <div className="absolute inset-0 bg-white/10 backdrop-blur-sm"></div>

                    {/* Icon */}
                    <div className={`relative z-10 flex items-center justify-center w-8 h-8 sm:w-10 sm:h-10 rounded-xl sm:rounded-2xl flex-shrink-0 ${styles.iconBg}`}>
                        <span className="material-symbols-outlined text-[20px] sm:text-[24px] filled">{styles.icon}</span>
                    </div>

                    {/* Content */}
                    <div className="relative z-10 flex-1 min-w-0">
                        <p className="text-xs sm:text-sm font-semibold text-white/95 line-clamp-2 leading-snug">{toast.message}</p>
                    </div>

                    {/* Close button */}
                    <button
                        type="button"
                        onClick={() => removeToast(toast.id)}
                        className="relative z-10 w-8 h-8 flex items-center justify-center rounded-full bg-white/20 hover:bg-white/30 transition-colors flex-shrink-0"
                    >
                        <span className="material-symbols-outlined text-[18px]">close</span>
                    </button>

                    {/* Progress bar */}
                    <div className="absolute bottom-0 left-0 right-0 h-1 bg-white/20">
                        <div className="h-full bg-white/60 rounded-full animate-shrink"></div>
                    </div>
                </div>
            );
        }

        function ToastContainer({ toasts, removeToast }) {
            return (
                <div className="fixed bottom-20 left-3.5 right-3.5 sm:left-auto sm:right-6 lg:bottom-6 z-[70] flex flex-col gap-3 sm:max-w-sm">
                    {toasts.map(toast => (
                        <ToastItem key={toast.id} toast={toast} removeToast={removeToast} />
                    ))}
                </div>
            );
        }



        (function mountAutoPostApp() {
            var rootEl = document.getElementById('root');
            if (!rootEl) return;
            if (typeof ReactDOM.createRoot === 'function') {
                ReactDOM.createRoot(rootEl).render(<App />);
            } else {
                ReactDOM.render(<App />, rootEl);
            }
        })();
