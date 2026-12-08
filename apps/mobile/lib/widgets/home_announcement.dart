import 'package:flutter/material.dart';

/// The office's current app announcement. Empty announcements leave no gap.
class HomeAnnouncement extends StatelessWidget {
  const HomeAnnouncement({super.key, required this.text, this.color = '', this.buttonLabel = '', this.onTap});

  final String text;
  final String color;
  final String buttonLabel;
  final VoidCallback? onTap;

  @override
  Widget build(BuildContext context) {
    final message = text.trim();
    if (message.isEmpty) return const SizedBox.shrink();
    final validColor = RegExp(r'^#[0-9a-fA-F]{6}$').hasMatch(color);
    final background = validColor ? Color(int.parse('FF${color.substring(1)}', radix: 16)) : const Color(0xFF12418A);
    final foreground = background.computeLuminance() > .179 ? const Color(0xFF111827) : Colors.white;
    final label = buttonLabel.trim();
    final content = Container(
      width: double.infinity,
      padding: const EdgeInsets.symmetric(horizontal: 16, vertical: 14),
      decoration: BoxDecoration(
        color: background,
        borderRadius: BorderRadius.circular(20),
        boxShadow: [BoxShadow(color: background.withOpacity(.18), blurRadius: 16, offset: const Offset(0, 6))],
      ),
      child: Row(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Container(
            padding: const EdgeInsets.all(8),
            decoration: BoxDecoration(color: foreground.withOpacity(.14), borderRadius: BorderRadius.circular(12)),
            child: Icon(Icons.campaign_outlined, color: foreground, size: 22),
          ),
          const SizedBox(width: 12),
          Expanded(
            child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
              Text('اطلاعیه', style: TextStyle(color: foreground, fontWeight: FontWeight.bold, fontSize: 13)),
              const SizedBox(height: 4),
              Text(message, style: TextStyle(color: foreground, fontSize: 13, height: 1.6)),
              if (onTap != null && label.isNotEmpty) ...[
                const SizedBox(height: 8),
                Row(mainAxisSize: MainAxisSize.min, children: [
                  Flexible(child: Text(label, style: TextStyle(color: foreground, fontWeight: FontWeight.bold))),
                  const SizedBox(width: 5),
                  TweenAnimationBuilder<double>(
                    tween: Tween(begin: 5, end: 0),
                    duration: MediaQuery.disableAnimationsOf(context) ? Duration.zero : const Duration(milliseconds: 600),
                    curve: Curves.easeOut,
                    builder: (_, offset, child) => Transform.translate(offset: Offset(offset, 0), child: child),
                    child: Icon(Icons.arrow_back_rounded, color: foreground, size: 18),
                  ),
                ]),
              ],
            ]),
          ),
        ],
      ),
    );
    return onTap == null ? content : Semantics(button: true, child: InkWell(onTap: onTap, borderRadius: BorderRadius.circular(20), child: content));
  }
}
