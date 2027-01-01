package com.webedge.vasu.ui

import android.provider.Settings
import androidx.compose.animation.animateColorAsState
import androidx.compose.animation.core.tween
import androidx.compose.foundation.Canvas
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableFloatStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.setValue
import androidx.compose.runtime.withFrameNanos
import androidx.compose.ui.Modifier
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.BlendMode
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.Path
import androidx.compose.ui.graphics.drawscope.DrawScope
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.unit.dp
import com.webedge.vasu.Phase
import kotlin.math.PI
import kotlin.math.cos
import kotlin.math.sin

/**
 * The assistant's presence. Its colour says whose turn it is, and its surface
 * moves with whichever voice is being heard.
 */
@Composable
fun Orb(phase: Phase, level: () -> Float, modifier: Modifier = Modifier, recording: Boolean = false) {
    val color by animateColorAsState(
        when {
            recording -> Hue.coral
            phase == Phase.LISTENING -> Hue.teal
            phase == Phase.THINKING -> Hue.blue
            phase == Phase.SPEAKING -> Hue.warm
            else -> Color(0xFF3B6F86)
        },
        tween(500), label = "orb",
    )
    val now by rememberUpdatedState(phase)
    var time by remember { mutableFloatStateOf(0f) }
    var loud by remember { mutableFloatStateOf(0f) }
    val resolver = LocalContext.current.contentResolver
    // "Remove animations" in Android's accessibility settings; the colour still changes.
    val still = remember { Settings.Global.getFloat(resolver, Settings.Global.ANIMATOR_DURATION_SCALE, 1f) == 0f }
    LaunchedEffect(still) {
        if (still) return@LaunchedEffect
        var last = 0L
        while (true) withFrameNanos { t ->
            val dt = if (last == 0L) 0f else ((t - last) / 1e9f).coerceAtMost(0.1f)
            last = t
            val target = if (now == Phase.LISTENING || now == Phase.SPEAKING) level() else 0f
            // Rises with a syllable and settles slower than it rose.
            loud += (target - loud) * (dt * if (target > loud) 14f else 5f).coerceAtMost(1f)
            time += dt * when (now) {
                Phase.IDLE -> 0.35f
                Phase.THINKING -> 1.9f
                else -> 0.8f + loud
            }
        }
    }
    Canvas(modifier) { orb(color, time, loud) }
}

private fun DrawScope.orb(color: Color, t: Float, loud: Float) {
    val r = size.minDimension * 0.29f * (1f + loud * 0.12f)
    val c = center

    drawCircle(
        Brush.radialGradient(
            0f to color.copy(alpha = 0.30f + loud * 0.25f), 0.55f to color.copy(alpha = 0.09f), 1f to Color.Transparent,
            center = c, radius = size.minDimension * 0.5f,
        ),
        radius = size.minDimension * 0.5f,
    )

    val wobble = 0.035f + loud * 0.13f
    val tints = listOf(color, lerp(color, Hue.blue, 0.55f), lerp(color, Color.White, 0.35f))
    tints.forEachIndexed { i, tint ->
        val shift = i * 2.1f
        val at = c + Offset(cos(t * 0.7f + shift) * r * 0.07f, sin(t * 0.9f + shift) * r * 0.07f)
        drawPath(
            blob(at, r * (1f - i * 0.09f), wobble, t + shift, i),
            Brush.radialGradient(
                0f to tint.copy(alpha = 0.08f), 0.62f to tint.copy(alpha = 0.26f), 1f to tint.copy(alpha = 0.62f),
                center = at + Offset(r * 0.18f, r * 0.26f), radius = r * 1.25f,
            ),
            blendMode = BlendMode.Plus,
        )
    }

    drawPath(blob(c, r * 1.02f, wobble, t, 0), color.copy(alpha = 0.55f), style = Stroke(1.2.dp.toPx()))
    // Rings that spread with the voice.
    for (i in 1..2) {
        val spread = (r * (1.12f + i * 0.13f + loud * 0.12f * i)).coerceAtMost(size.minDimension * 0.47f)
        drawPath(blob(c, spread, wobble * 0.6f, t * 0.8f + i, i), color.copy(alpha = (0.05f + loud * 0.3f) / i), style = Stroke(1.dp.toPx()))
    }
    val shine = c - Offset(r * 0.34f, r * 0.42f)
    drawCircle(Brush.radialGradient(listOf(Color.White.copy(alpha = 0.28f), Color.Transparent), shine, r * 0.5f), r * 0.5f, shine)
}

private fun lerp(a: Color, b: Color, f: Float) = androidx.compose.ui.graphics.lerp(a, b, f)

private fun blob(center: Offset, radius: Float, wobble: Float, t: Float, kind: Int): Path {
    val steps = 90
    val path = Path()
    for (s in 0..steps) {
        val a = (2 * PI * s / steps).toFloat()
        val bend = sin(a * (2 + kind) + t * 1.3f) * 0.5f + sin(a * (3 + kind) - t * 1.7f) * 0.32f + sin(a * 5 + t * 2.3f) * 0.18f
        val d = radius * (1f + wobble * bend)
        val x = center.x + cos(a) * d
        val y = center.y + sin(a) * d
        if (s == 0) path.moveTo(x, y) else path.lineTo(x, y)
    }
    path.close()
    return path
}
