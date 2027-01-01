package com.webedge.vasu.device

import android.accessibilityservice.AccessibilityService
import android.os.Bundle
import android.view.accessibility.AccessibilityEvent
import android.view.accessibility.AccessibilityNodeInfo

/**
 * Acts on other apps' screens, only when a request asks for it. It ignores
 * every event it is sent, and keeps nothing it reads.
 */
class VasuAccessibilityService : AccessibilityService() {
    override fun onServiceConnected() {
        instance = this
    }

    override fun onUnbind(intent: android.content.Intent?): Boolean {
        instance = null
        return super.onUnbind(intent)
    }

    override fun onDestroy() {
        instance = null
        super.onDestroy()
    }

    override fun onAccessibilityEvent(event: AccessibilityEvent?) = Unit
    override fun onInterrupt() = Unit

    val packageOnScreen: String get() = rootInActiveWindow?.packageName?.toString().orEmpty()

    /** The visible text in reading order, one item to a line. Passwords are left out. */
    fun readScreen(limit: Int = 8_000): String {
        val lines = LinkedHashSet<String>()
        var size = 0
        everyNode { node ->
            if (!node.isPassword && node.isVisibleToUser) {
                val said = (node.text ?: node.contentDescription)?.toString()?.trim().orEmpty()
                if (said.isNotEmpty()) {
                    val line = hideCodes(said.take(500)) + when {
                        node.isEditable -> " [text field]"
                        node.isCheckable -> if (node.isChecked) " [on]" else " [off]"
                        node.isClickable -> " [button]"
                        else -> ""
                    }
                    if (lines.add(line)) size += line.length + 1
                }
            }
            size < limit
        }
        return lines.joinToString("\n")
    }

    /** The first visible item `test` accepts. */
    fun find(test: (AccessibilityNodeInfo) -> Boolean): AccessibilityNodeInfo? {
        var found: AccessibilityNodeInfo? = null
        everyNode { node ->
            if (node.isVisibleToUser && test(node)) found = node
            found == null
        }
        return found
    }

    fun findLabel(label: String): AccessibilityNodeInfo? {
        val wanted = label.trim().lowercase()
        fun said(n: AccessibilityNodeInfo) = listOfNotNull(n.text, n.contentDescription, n.hintText).map { it.toString().trim().lowercase() }
        return find { wanted in said(it) }
            ?: find { n -> said(n).any { it.startsWith(wanted) } }
            ?: find { n -> said(n).any { wanted in it } }
    }

    /** Presses the item, or whatever it sits inside that can be pressed. */
    fun press(node: AccessibilityNodeInfo): Boolean {
        var at: AccessibilityNodeInfo? = node
        while (at != null) {
            if (at.isClickable && at.isEnabled) return at.performAction(AccessibilityNodeInfo.ACTION_CLICK)
            at = at.parent
        }
        return false
    }

    fun type(node: AccessibilityNodeInfo, text: String): Boolean = node.performAction(
        AccessibilityNodeInfo.ACTION_SET_TEXT,
        Bundle().apply { putCharSequence(AccessibilityNodeInfo.ACTION_ARGUMENT_SET_TEXT_CHARSEQUENCE, text) },
    )

    fun scroll(down: Boolean): Boolean {
        val list = find { it.isScrollable } ?: return false
        return list.performAction(if (down) AccessibilityNodeInfo.ACTION_SCROLL_FORWARD else AccessibilityNodeInfo.ACTION_SCROLL_BACKWARD)
    }

    private fun everyNode(visit: (AccessibilityNodeInfo) -> Boolean) {
        val stack = ArrayDeque<AccessibilityNodeInfo>()
        stack += rootInActiveWindow ?: return
        var seen = 0
        // Some web pages have tens of thousands of nodes, and each is a call to another process.
        while (stack.isNotEmpty() && seen++ < 3_000) {
            val node = stack.removeLast()
            if (!visit(node)) return
            for (i in node.childCount - 1 downTo 0) node.getChild(i)?.let(stack::addLast)
        }
    }

    companion object {
        /** Null while the person has not switched it on in Android's settings. */
        @Volatile var instance: VasuAccessibilityService? = null
            private set
    }
}
