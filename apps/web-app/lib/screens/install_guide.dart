import 'package:flutter/material.dart';
import 'package:flutter/services.dart';

import '../core/theme.dart';
import '../platform/web_bridge.dart';
import '../services/push.dart';
import '../widgets/widgets.dart';

/// «نصب روی صفحهٔ اصلی» and «اعلان‌های لحظه‌ای», in one place.
///
/// iOS never shows an install button: Safari has no `beforeinstallprompt`, so a
/// web app that only offers a button simply has no way to be installed on an
/// iPhone. The honest design is the one below — a short, exact, per-browser set
/// of steps (Share → Add to Home Screen), shown only when the app is *not*
/// already installed, plus the notification switch that iOS only honours after
/// installation.
Future<void> showInstallGuide(BuildContext context, WebRuntime runtime) async {
  await showModalBottomSheet<void>(
    context: context,
    isScrollControlled: true,
    showDragHandle: true,
    builder: (ctx) => _InstallGuideSheet(runtime: runtime),
  );
}

class _InstallGuideSheet extends StatelessWidget {
  const _InstallGuideSheet({required this.runtime});
  final WebRuntime runtime;

  @override
  Widget build(BuildContext context) {
    final ios = runtime.isIos;
    final steps = ios
        ? const [
            'این صفحه را در Safari باز کنید (اگر از اپ دیگری باز شده، دکمهٔ اشتراک‌گذاری Safari را بزنید).',
            'دکمهٔ «اشتراک‌گذاری» (مربع با فلش رو به بالا) را در نوار پایین بزنید.',
            'در فهرست، «Add to Home Screen» یا «افزودن به صفحهٔ اصلی» را انتخاب کنید.',
            'نام «تک پیشخوان» را تأیید و «Add» را بزنید؛ سپس اپ را از آیکن صفحهٔ اصلی باز کنید.',
          ]
        : runtime.platform == 'android'
            ? const [
                'این صفحه را در Chrome باز کنید.',
                'منوی سه‌نقطه (⋮) بالا را بزنید.',
                '«Install app» یا «افزودن به صفحهٔ اصلی» را انتخاب کنید.',
                'تأیید کنید؛ آیکن تک پیشخوان به صفحهٔ اصلی اضافه می‌شود.',
              ]
            : const [
                'در مرورگر دسکتاپ، از نوار آدرس آیکن نصب (⊕ یا صفحه‌نمایش) را بزنید.',
                'یا از منوی مرورگر «Install app» را انتخاب کنید.',
                'پس از نصب، اپ در پنجرهٔ مستقل و بدون نوار مرورگر باز می‌شود.',
              ];
    final link = Uri.base.origin;
    // Inside Instagram/Telegram/… there is no share sheet, so the only truthful
    // instruction is "open this in Safari". Leading with the four steps would be
    // a dead end for the customer, who will look for a button that is not there.
    final inApp = runtime.inAppBrowser;
    return SafeArea(
      child: Padding(
        padding: const EdgeInsets.fromLTRB(20, 4, 20, 22),
        child: Column(
          mainAxisSize: MainAxisSize.min,
          crossAxisAlignment: CrossAxisAlignment.stretch,
          children: [
            Row(
              children: [
                Container(
                  padding: const EdgeInsets.all(10),
                  decoration: BoxDecoration(color: PishkanColors.primary.withOpacity(0.1), borderRadius: BorderRadius.circular(14)),
                  child: Icon(inApp ? Icons.open_in_browser_rounded : Icons.add_to_home_screen_rounded, color: PishkanColors.primary),
                ),
                const SizedBox(width: 12),
                Expanded(
                  child: Text(
                    inApp ? 'این صفحه را در Safari باز کنید' : 'نصب تک پیشخوان روی این دستگاه',
                    style: const TextStyle(fontWeight: FontWeight.w800, fontSize: 15),
                  ),
                ),
              ],
            ),
            const SizedBox(height: 12),
            if (inApp) ...[
              Text(
                'این صفحه داخل «${runtime.webview}» باز شده و آن اپ اجازهٔ نصب روی صفحهٔ اصلی آیفون را نمی‌دهد. '
                'دکمهٔ «کپی لینک» را بزنید، Safari را باز کنید و لینک را در نوار آدرس بچسبانید.',
                style: const TextStyle(height: 1.9, fontSize: 13),
              ),
              const SizedBox(height: 12),
              Row(
                children: [
                  Expanded(
                    child: OutlinedButton.icon(
                      onPressed: () async {
                        await Clipboard.setData(ClipboardData(text: link));
                        if (!context.mounted) return;
                        showSnack(context, 'لینک کپی شد؛ آن را در Safari بچسبانید.');
                      },
                      icon: const Icon(Icons.copy_rounded, size: 18),
                      label: const Text('کپی لینک'),
                    ),
                  ),
                  const SizedBox(width: 10),
                  Expanded(
                    child: FilledButton(
                      onPressed: () => Navigator.of(context).pop(),
                      child: const Text('بستن'),
                    ),
                  ),
                ],
              ),
              const SizedBox(height: 8),
              const Text(
                'پس از باز شدن در Safari: دکمهٔ اشتراک‌گذاری ← «Add to Home Screen».',
                style: TextStyle(height: 1.8, fontSize: 12, color: PishkanColors.mutedText),
              ),
            ],
            for (var i = 0; i < steps.length; i++)
              Padding(
                padding: const EdgeInsets.only(bottom: 10),
                child: Row(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    Container(
                      width: 22,
                      height: 22,
                      alignment: Alignment.center,
                      decoration: BoxDecoration(color: PishkanColors.primary.withOpacity(0.12), shape: BoxShape.circle),
                      child: Text('${i + 1}', style: const TextStyle(fontSize: 11.5, fontWeight: FontWeight.w800, color: PishkanColors.primary)),
                    ),
                    const SizedBox(width: 10),
                    Expanded(child: Text(steps[i], style: const TextStyle(height: 1.9, fontSize: 13))),
                  ],
                ),
              ),
            if (ios && !inApp)
              Container(
                margin: const EdgeInsets.only(top: 4),
                padding: const EdgeInsets.all(12),
                decoration: BoxDecoration(color: const Color(0xFFEFF6FF), borderRadius: BorderRadius.circular(12)),
                child: const Text(
                  'در آیفون اعلان‌های لحظه‌ای فقط بعد از نصب اپ (افزودن به صفحهٔ اصلی) و با iOS 16.4 یا بالاتر کار می‌کنند.',
                  style: TextStyle(height: 1.85, fontSize: 12, color: Color(0xFF1E3A5F)),
                ),
              ),
            if (!inApp) ...[
              const SizedBox(height: 14),
              FilledButton(
                onPressed: () => Navigator.of(context).pop(),
                child: const Text('متوجه شدم'),
              ),
            ],
          ],
        ),
      ),
    );
  }
}

/// The card the profile screen shows: install state, install action, and the
/// notification switch with the real reason it is unavailable when it is.
class InstallAndNotificationsCard extends StatefulWidget {
  const InstallAndNotificationsCard({super.key});

  @override
  State<InstallAndNotificationsCard> createState() => _InstallAndNotificationsCardState();
}

class _InstallAndNotificationsCardState extends State<InstallAndNotificationsCard> {
  WebRuntime _runtime = const WebRuntime();
  bool _busy = false;
  String _message = '';

  @override
  void initState() {
    super.initState();
    _load();
  }

  Future<void> _load() async {
    final runtime = await readRuntimeState();
    if (!mounted) return;
    setState(() {
      _runtime = runtime;
      _message = '';
    });
  }

  Future<void> _install() async {
    setState(() => _busy = true);
    try {
      if (_runtime.canPromptInstall) {
        final result = await promptInstall();
        if (!mounted) return;
        if (result != 'accepted' && result != 'dismissed') {
          await showInstallGuide(context, _runtime);
        }
        await _load();
      } else {
        await showInstallGuide(context, _runtime);
      }
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  Future<void> _enableNotifications() async {
    setState(() {
      _busy = true;
      _message = '';
    });
    try {
      final permission = await PushService.requestPermission();
      if (!mounted) return;
      if (permission != 'granted') {
        setState(() => _message = permission == 'denied'
            ? 'اجازهٔ اعلان رد شده است؛ از تنظیمات مرورگر یا تنظیمات iOS آن را برای این اپ فعال کنید.'
            : 'اجازهٔ اعلان داده نشد. برای فعال‌سازی دوباره تلاش کنید.');
        return;
      }
      await PushService.registerWithServer(force: true);
      final error = await PushService.lastError();
      if (!mounted) return;
      setState(() => _message = error ?? 'اعلان‌های لحظه‌ای برای این دستگاه فعال شد.');
      await _load();
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    final installed = _runtime.standalone;
    final permission = _runtime.notifications;
    final pushSupport = PushService.supportSummary;
    final pushBlocked = !_runtime.secure || !_runtime.push || !_runtime.serviceWorker || pushSupport == 'ios-version' || pushSupport == 'ios-install';

    return SoftCard(
      padding: const EdgeInsets.symmetric(vertical: 4, horizontal: 8),
      child: Column(
        children: [
          ListTile(
            leading: Container(
              padding: const EdgeInsets.all(9),
              decoration: BoxDecoration(color: PishkanColors.primary.withOpacity(0.1), borderRadius: BorderRadius.circular(12)),
              child: Icon(installed ? Icons.verified_rounded : Icons.install_mobile_rounded, color: PishkanColors.primary, size: 20),
            ),
            title: const Text('نصب روی صفحهٔ اصلی', style: TextStyle(fontWeight: FontWeight.w700, fontSize: 13.5)),
            subtitle: Text(
              installed ? 'این اپ از آیکن صفحهٔ اصلی و در حالت مستقل اجرا شده است.' : 'بدون نوار مرورگر، مثل یک اپ معمولی باز می‌شود.',
              style: const TextStyle(fontSize: 11.5, height: 1.7),
            ),
            trailing: installed ? null : Icon(Icons.chevron_left_rounded),
            onTap: installed || _busy ? null : _install,
          ),
          const Divider(height: 1),
          ListTile(
            leading: Container(
              padding: const EdgeInsets.all(9),
              decoration: BoxDecoration(color: PishkanColors.primary.withOpacity(0.1), borderRadius: BorderRadius.circular(12)),
              child: Icon(permission == 'granted' ? Icons.notifications_active_rounded : Icons.notifications_off_rounded, color: PishkanColors.primary, size: 20),
            ),
            title: const Text('اعلان‌های لحظه‌ای', style: TextStyle(fontWeight: FontWeight.w700, fontSize: 13.5)),
            subtitle: Text(
              pushBlocked
                  ? (pushSupport == 'ios-install'
                      ? 'در آیفون، اول اپ را به صفحهٔ اصلی اضافه کنید؛ اعلان سپس فعال می‌شود.'
                      : pushSupport == 'ios-version'
                          ? 'این نسخهٔ iOS از اعلان وب پشتیبانی نمی‌کند (نیاز به iOS 16.4+).'
                          : !_runtime.secure
                              ? 'اعلان لحظه‌ای فقط روی نشانی امن (HTTPS) فعال می‌شود.'
                              : 'این مرورگر از اعلان لحظه‌ای پشتیبانی نمی‌کند؛ اعلان‌ها داخل اپ دیده می‌شوند.')
                  : permission == 'granted'
                      ? 'فعال است؛ اعلان‌های پرونده و پیام‌ها به این دستگاه هم می‌رسند.'
                      : 'برای دریافت اعلان پرونده‌ها حتی وقتی اپ بسته است، آن را روشن کنید.',
              style: const TextStyle(fontSize: 11.5, height: 1.7),
            ),
            trailing: _busy
                ? const SizedBox(width: 20, height: 20, child: CircularProgressIndicator(strokeWidth: 2))
                : TextButton(
                    onPressed: pushBlocked || permission == 'granted' ? null : _enableNotifications,
                    child: Text(permission == 'granted' ? 'فعال' : 'فعال‌سازی'),
                  ),
          ),
          if (_message.isNotEmpty)
            Padding(
              padding: const EdgeInsets.fromLTRB(16, 2, 16, 12),
              child: Text(_message, style: const TextStyle(fontSize: 11.5, height: 1.8, color: PishkanColors.mutedText)),
            ),
        ],
      ),
    );
  }
}
