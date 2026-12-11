package com.jmsocean.chat.ui

import android.widget.Toast
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.LinearProgressIndicator
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.jmsocean.chat.data.Api
import com.jmsocean.chat.data.HrMySalaryReply
import com.jmsocean.chat.data.HrPayLine
import com.jmsocean.chat.data.HrPayslip
import com.jmsocean.chat.data.HrPayslipRow
import java.text.NumberFormat
import java.util.Locale

// My HR, phase 3: my payslips (released by HR when a month is locked) and my salary.
// Salary is private: the server shows only my own.

private val INR: NumberFormat = NumberFormat.getIntegerInstance(Locale.forLanguageTag("en-IN"))
private fun rs(v: Double): String = "₹" + INR.format(Math.round(v))
private fun nm(v: Double): String = if (v % 1.0 == 0.0) v.toLong().toString() else v.toString()
private val GREEN = Color(0xFF0E9F6E)

@Composable
private fun PCard(content: @Composable () -> Unit) {
    Column(Modifier.fillMaxWidth().padding(horizontal = 12.dp, vertical = 6.dp)
        .background(MaterialTheme.colorScheme.surface, RoundedCornerShape(16.dp))
        .border(1.dp, MaterialTheme.colorScheme.outlineVariant, RoundedCornerShape(16.dp))
        .padding(14.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) { content() }
}

@Composable
private fun PMuted(text: String) = Text(text, fontSize = 12.sp, color = MaterialTheme.colorScheme.onSurfaceVariant)

@Composable
fun HrPayslipsTab() {
    val ctx = LocalContext.current
    var rows by remember { mutableStateOf<List<HrPayslipRow>?>(null) }
    var salary by remember { mutableStateOf<HrMySalaryReply?>(null) }
    var open by remember { mutableStateOf<String?>(null) }
    LaunchedEffect(Unit) {
        runCatching { Api.hrPayslips() }.onSuccess { rows = it.rows }.onFailure { rows = emptyList(); Toast.makeText(ctx, it.message, Toast.LENGTH_LONG).show() }
        runCatching { Api.hrMySalary() }.onSuccess { salary = it }
    }
    PCard {
        Text("🧾 My payslips", fontWeight = FontWeight.Bold, fontSize = 16.sp)
        val r = rows
        when {
            r == null -> LinearProgressIndicator(Modifier.fillMaxWidth())
            r.isEmpty() -> PMuted("No payslips yet. They show here once HR locks the month.")
            else -> r.forEachIndexed { i, p ->
                if (i > 0) HorizontalDivider()
                Row(Modifier.fillMaxWidth().clickable { open = p.month }.padding(vertical = 4.dp), verticalAlignment = Alignment.CenterVertically) {
                    Column(Modifier.weight(1f)) {
                        Text(p.label, fontWeight = FontWeight.SemiBold)
                        PMuted("${nm(p.paid_days)} paid days · gross ${rs(p.gross)}${if (p.status == "paid") " · paid" else ""}")
                    }
                    Text(rs(p.net), fontWeight = FontWeight.ExtraBold, color = GREEN, fontSize = 16.sp)
                    Text("  ›", color = MaterialTheme.colorScheme.onSurfaceVariant)
                }
            }
        }
    }
    salary?.let { s ->
        PCard {
            Text("💰 My salary", fontWeight = FontWeight.Bold, fontSize = 16.sp)
            val st = s.structure
            val est = s.estimate
            if (st == null || est == null) PMuted("HR has not set your salary in JMS yet.")
            else {
                PMuted("From ${st.effective_from} · ${if (st.tax_regime == "old") "old" else "new"} tax regime")
                if (st.pay_type == "daily") Line("Daily wage", st.daily_rate)
                else st.components.forEach { Line(it.label, it.amount) }
                est.deductions.forEach { Line("less ${it.label}", -it.amount, muted = true) }
                HorizontalDivider()
                Row { Text("Take-home (full month)", Modifier.weight(1f), fontWeight = FontWeight.Bold); Text(rs(est.net), fontWeight = FontWeight.ExtraBold, color = GREEN) }
                PMuted("Cost to company ${rs(est.ctc_year)} a year. The real payslip uses your attendance.")
            }
        }
    }
    open?.let { m -> PayslipDialog(m) { open = null } }
}

@Composable
private fun Line(label: String, amount: Double, muted: Boolean = false) {
    val c = if (muted) MaterialTheme.colorScheme.onSurfaceVariant else MaterialTheme.colorScheme.onSurface
    Row(Modifier.fillMaxWidth()) {
        Text(label, Modifier.weight(1f), fontSize = 13.sp, color = c)
        Text(if (amount < 0) "−${rs(-amount)}" else rs(amount), fontSize = 13.sp, color = c)
    }
}

@Composable
private fun Section(title: String, lines: List<HrPayLine>, total: Double) {
    Text(title, fontWeight = FontWeight.Bold, fontSize = 13.sp, color = MaterialTheme.colorScheme.primary)
    if (lines.isEmpty()) PMuted("None")
    lines.forEach { Line(it.label, it.amount) }
    Row(Modifier.fillMaxWidth()) {
        Text("Total", Modifier.weight(1f), fontWeight = FontWeight.Bold, fontSize = 13.sp)
        Text(rs(total), fontWeight = FontWeight.Bold, fontSize = 13.sp)
    }
}

@Composable
private fun PayslipDialog(month: String, onClose: () -> Unit) {
    val ctx = LocalContext.current
    var p by remember { mutableStateOf<HrPayslip?>(null) }
    LaunchedEffect(month) {
        runCatching { Api.hrPayslip(month) }.onSuccess { p = it }.onFailure { Toast.makeText(ctx, it.message, Toast.LENGTH_LONG).show(); onClose() }
    }
    AlertDialog(onDismissRequest = onClose,
        title = { Text(p?.let { "Payslip · ${it.label}" } ?: "Payslip") },
        text = {
            val s = p
            if (s == null) LinearProgressIndicator(Modifier.fillMaxWidth())
            else Column(Modifier.heightIn(max = 520.dp).verticalScroll(rememberScrollState()), verticalArrangement = Arrangement.spacedBy(6.dp)) {
                PMuted(listOfNotNull(s.employee.employee_code, s.employee.designation, s.employee.uan?.let { "UAN $it" }).joinToString(" · "))
                PMuted("Paid days ${nm(s.paid_days)} of ${s.calendar_days}${if (s.pay_type == "daily") " · days paid ${nm(s.paid_units)}" else ""}${if (s.lop_days > 0) " · loss of pay ${nm(s.lop_days)}" else ""}${if (s.ot_hours > 0) " · OT ${nm(s.ot_hours)} h" else ""}")
                Spacer(Modifier.width(4.dp))
                Section("Earnings", s.earnings, s.gross)
                HorizontalDivider()
                Section("Deductions", s.deductions, s.total_deductions)
                if (s.reimbursements.isNotEmpty()) {
                    HorizontalDivider()
                    Section("Expenses paid back (not salary)", s.reimbursements, s.reimbursements.sumOf { it.amount })
                }
                Column(Modifier.fillMaxWidth().background(Color(0xFFE3F8EF), RoundedCornerShape(12.dp)).padding(12.dp)) {
                    Row(verticalAlignment = Alignment.CenterVertically) {
                        Text("NET PAY", Modifier.weight(1f), fontWeight = FontWeight.Bold, fontSize = 12.sp, color = GREEN)
                        Text(rs(s.net), fontWeight = FontWeight.ExtraBold, fontSize = 22.sp, color = GREEN)
                    }
                    Text(s.net_words, fontSize = 11.sp, color = Color(0xFF33536A))
                }
                if (s.employer.isNotEmpty()) PMuted("Employer also pays: " + s.employer.joinToString(" · ") { "${it.label} ${rs(it.amount)}" })
                PMuted("Year to date (FY ${s.fy}): gross ${rs(s.ytd.gross)} · PF ${rs(s.ytd.pf)} · TDS ${rs(s.ytd.tds)}")
                s.employee.account?.let { PMuted("Paid to ${listOfNotNull(s.employee.bank, it).joinToString(" ")}${s.paid_on?.let { d -> " on $d" } ?: ""}") }
                PMuted("For a PDF, open JMS on the website: HR › Payroll › My payslips.")
            }
        },
        confirmButton = { TextButton(onClick = onClose) { Text("Close") } })
}
