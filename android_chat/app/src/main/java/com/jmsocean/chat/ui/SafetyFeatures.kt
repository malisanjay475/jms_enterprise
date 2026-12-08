package com.jmsocean.chat.ui

import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Checkbox
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.RadioButton
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp

// Block and report (Google Play's rules for apps where people send each other content).
// The server side is BACKEND/src/modules/chat/chatSafety.js.

private val REASONS = listOf(
    "spam" to "Spam",
    "abuse" to "Abuse or harassment",
    "inappropriate" to "Inappropriate content",
    "other" to "Other"
)

/** What is being reported: a person, or one of their messages. */
data class ReportTarget(val username: String, val messageId: String? = null)

/**
 * Pick a reason, add an optional note, and (when [canBlock]) also block the person.
 * onSend(reason, details, block).
 */
@Composable
fun ReportDialog(target: ReportTarget, canBlock: Boolean, onSend: (String, String, Boolean) -> Unit, onClose: () -> Unit) {
    var reason by remember { mutableStateOf<String?>(null) }
    var details by remember { mutableStateOf("") }
    var alsoBlock by remember { mutableStateOf(false) }
    AlertDialog(
        onDismissRequest = onClose,
        title = { Text(if (target.messageId != null) "Report message" else "Report ${target.username}") },
        text = {
            Column {
                Text(
                    if (target.messageId != null) "The JMS admins will see this message and who sent it. ${target.username} is not told."
                    else "The JMS admins will review it. ${target.username} is not told.",
                    fontSize = 13.sp, color = MaterialTheme.colorScheme.onSurfaceVariant
                )
                REASONS.forEach { (code, label) ->
                    Row(
                        Modifier.fillMaxWidth().clickable { reason = code }.padding(vertical = 2.dp),
                        verticalAlignment = Alignment.CenterVertically
                    ) {
                        RadioButton(selected = reason == code, onClick = { reason = code })
                        Text(label)
                    }
                }
                OutlinedTextField(
                    value = details, onValueChange = { details = it.take(1000) },
                    label = { Text("Details (optional)") }, maxLines = 4,
                    modifier = Modifier.fillMaxWidth().padding(top = 4.dp)
                )
                if (canBlock) Row(
                    Modifier.fillMaxWidth().clickable { alsoBlock = !alsoBlock }.padding(top = 6.dp),
                    verticalAlignment = Alignment.CenterVertically
                ) {
                    Checkbox(checked = alsoBlock, onCheckedChange = { alsoBlock = it })
                    Text("Also block ${target.username}")
                }
            }
        },
        confirmButton = {
            TextButton(enabled = reason != null, onClick = { reason?.let { onSend(it, details.trim(), alsoBlock) } }) {
                Text("Report", color = if (reason != null) MaterialTheme.colorScheme.error else MaterialTheme.colorScheme.onSurfaceVariant)
            }
        },
        dismissButton = { TextButton(onClick = onClose) { Text("Cancel") } }
    )
}

/** Confirm before blocking. */
@Composable
fun BlockDialog(username: String, onBlock: () -> Unit, onClose: () -> Unit) {
    AlertDialog(
        onDismissRequest = onClose,
        title = { Text("Block $username?") },
        text = {
            Text("You will not be able to message or call each other in this chat. Groups you share are not affected. " +
                "$username is not told. You can unblock them any time.")
        },
        confirmButton = { TextButton(onClick = onBlock) { Text("Block", color = MaterialTheme.colorScheme.error) } },
        dismissButton = { TextButton(onClick = onClose) { Text("Cancel") } }
    )
}

/** Shown in place of the message box while a block is in force. */
@Composable
fun BlockedBar(username: String, blockedByMe: Boolean, onUnblock: () -> Unit) {
    Column(
        Modifier.fillMaxWidth().background(MaterialTheme.colorScheme.surface)
            .then(if (blockedByMe) Modifier.clickable(onClick = onUnblock) else Modifier)
            .padding(horizontal = 16.dp, vertical = 14.dp),
        horizontalAlignment = Alignment.CenterHorizontally
    ) {
        Text(
            if (blockedByMe) "You blocked $username." else "You can't reply to this chat.",
            textAlign = TextAlign.Center, color = MaterialTheme.colorScheme.onSurfaceVariant
        )
        if (blockedByMe) Text("Tap to unblock", fontWeight = FontWeight.SemiBold, color = Green, modifier = Modifier.padding(top = 2.dp))
    }
}
