import 'package:flutter/material.dart';

import '../core/theme.dart';
import '../platform/picked_document.dart';
import '../widgets/widgets.dart';

/// Document capture, web edition.
///
/// The Android build runs a live `camera` preview with a framing overlay, a
/// torch toggle and an in-app crop/rotate step. A browser cannot promise that:
/// iOS opens its own full-screen camera sheet, and an installed PWA can refuse
/// the in-page camera entirely — so a "live preview" here would be a black
/// rectangle on the one platform this build exists for.
///
/// What is kept is everything the customer actually needs: the instruction, one
/// big capture button, a review of the photo that came back, and the option to
/// take it again before it is attached. The bytes are identical to what the
/// Android build uploads, so the server-side quality screen behaves the same.
class DocumentCameraScreen extends StatefulWidget {
  const DocumentCameraScreen({super.key});

  @override
  State<DocumentCameraScreen> createState() => _DocumentCameraScreenState();
}

class _DocumentCameraScreenState extends State<DocumentCameraScreen> {
  PickedDocument? _capture;
  bool _busy = false;
  String? _error;

  @override
  void initState() {
    super.initState();
    _captureNow();
  }

  Future<void> _captureNow() async {
    if (_busy) return;
    setState(() {
      _busy = true;
      _error = null;
    });
    final picked = await captureDocumentPhoto();
    if (!mounted) return;
    setState(() {
      _busy = false;
      if (picked == null) {
        _error = 'عکسی گرفته نشد. اگر دسترسی دوربین را نبسته‌اید، دوباره تلاش کنید.';
      } else {
        _capture = picked;
      }
    });
  }

  @override
  Widget build(BuildContext context) {
    final capture = _capture;
    return Scaffold(
      backgroundColor: Colors.black,
      appBar: AppBar(
        backgroundColor: Colors.black,
        foregroundColor: Colors.white,
        title: const Text('دوربین مدرک', style: TextStyle(color: Colors.white)),
      ),
      body: SafeArea(
        child: Column(
          children: [
            const Padding(
              padding: EdgeInsets.all(12),
              child: Text(
                'مدرک را صاف، در نور کافی و کامل داخل کادر قرار دهید.',
                textAlign: TextAlign.center,
                style: TextStyle(color: Colors.white, fontFamily: 'Vazirmatn'),
              ),
            ),
            Expanded(
              child: Padding(
                padding: const EdgeInsets.all(14),
                child: ClipRRect(
                  borderRadius: BorderRadius.circular(16),
                  child: Container(
                    color: const Color(0xFF101B2C),
                    alignment: Alignment.center,
                    child: _busy
                        ? const CircularProgressIndicator(color: Colors.white)
                        : capture == null
                            ? Padding(
                                padding: const EdgeInsets.all(24),
                                child: Column(
                                  mainAxisSize: MainAxisSize.min,
                                  children: [
                                    const Icon(Icons.photo_camera_front_rounded, color: Colors.white54, size: 44),
                                    const SizedBox(height: 12),
                                    Text(
                                      _error ?? 'برای گرفتن عکس، دکمهٔ زیر را بزنید.',
                                      textAlign: TextAlign.center,
                                      style: const TextStyle(color: Colors.white70, height: 1.9, fontFamily: 'Vazirmatn'),
                                    ),
                                  ],
                                ),
                              )
                            : Image.memory(capture.bytes, fit: BoxFit.contain, gaplessPlayback: true),
                  ),
                ),
              ),
            ),
            Padding(
              padding: const EdgeInsets.fromLTRB(16, 4, 16, 18),
              child: Row(
                children: [
                  Expanded(
                    child: OutlinedButton.icon(
                      style: OutlinedButton.styleFrom(
                        foregroundColor: Colors.white,
                        side: const BorderSide(color: Colors.white24),
                        padding: const EdgeInsets.symmetric(vertical: 14),
                      ),
                      onPressed: _busy ? null : _captureNow,
                      icon: const Icon(Icons.cameraswitch_rounded),
                      label: Text(capture == null ? 'گرفتن عکس' : 'عکس دوباره'),
                    ),
                  ),
                  if (capture != null) ...[
                    const SizedBox(width: 12),
                    Expanded(
                      child: FilledButton.icon(
                        style: FilledButton.styleFrom(
                          backgroundColor: PishkanColors.primary,
                          padding: const EdgeInsets.symmetric(vertical: 14),
                        ),
                        onPressed: _busy ? null : () => Navigator.of(context).pop(capture),
                        icon: const Icon(Icons.check_rounded),
                        label: const Text('استفاده از این عکس'),
                      ),
                    ),
                  ],
                ],
              ),
            ),
          ],
        ),
      ),
    );
  }
}
