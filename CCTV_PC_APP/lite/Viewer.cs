using System;
using System.IO;
using System.Linq;
using System.Collections.Generic;
using System.Text;
using System.Drawing;
using System.Windows.Forms;
using System.Runtime.InteropServices;
using System.Security.Cryptography;
using System.Web.Script.Serialization;
using System.Threading.Tasks;

class Viewer : Form {
    const string SDK = "HCNetSDK.dll";
    [DllImport(SDK)] static extern bool NET_DVR_Init();
    [DllImport(SDK)] static extern int NET_DVR_Login_V30(string host, ushort port, string user, string password, [Out] byte[] info);
    [DllImport(SDK)] static extern int NET_DVR_RealPlay_V40(int id, int[] preview, IntPtr callback, IntPtr context);
    [DllImport(SDK)] static extern uint NET_DVR_GetLastError();
    [DllImport(SDK)] static extern bool NET_DVR_StopRealPlay(int handle);
    [DllImport(SDK)] static extern bool NET_DVR_Logout(int id);
    [DllImport(SDK)] static extern bool NET_DVR_Cleanup();
    [DllImport(SDK)] static extern int NET_DVR_GetRealPlayerIndex(int handle);
    [DllImport("PlayCtrl.dll")] static extern uint PlayM4_GetPlayedFrames(int port);

    public class Settings {
        public string name = "NVR 1";
        public string ip = "", user = "", secret = "", names = "";
        public ushort port = 8000;
        public int channels = 16, startChannel = 1, layout = 16;
        public string Password() {
            return Encoding.UTF8.GetString(ProtectedData.Unprotect(Convert.FromBase64String(secret), null, DataProtectionScope.CurrentUser));
        }
        public void SetPassword(string password) {
            if (password.Length > 0) secret = Convert.ToBase64String(ProtectedData.Protect(Encoding.UTF8.GetBytes(password), null, DataProtectionScope.CurrentUser));
        }
    }
    static readonly string file = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "JMS CCTV Lite", "settings.json");
    public class Profile {
        public List<Settings> recorders = new List<Settings>();
        public int layout = 16, selected = -1;
        public void Save() {
            Directory.CreateDirectory(Path.GetDirectoryName(file));
            File.WriteAllText(file+".tmp",new JavaScriptSerializer().Serialize(this));
            if(File.Exists(file)) File.Replace(file+".tmp",file,null);
            else File.Move(file+".tmp",file);
        }
        public static Profile Load(string json) {
            var serializer = new JavaScriptSerializer();
            var p = serializer.Deserialize<Profile>(json);
            if (p.recorders.Count==0) {
                var old = serializer.Deserialize<Settings>(json);
                if (!String.IsNullOrWhiteSpace(old.ip)) p.recorders.Add(old);
            }
            if (!new int[]{1,4,9,16}.Contains(p.layout)) p.layout=16;
            if (p.selected<0 || p.selected>=p.recorders.Count) p.selected=-1;
            return p;
        }
    }
    class Session { public int login=-1, offset; public string error; }
    readonly Dictionary<Settings,Session> sessions = new Dictionary<Settings,Session>();
    readonly List<Tuple<Settings,int>> cameras = new List<Tuple<Settings,int>>();
    Profile profile = new Profile();
    int page, focus = -1;
    void SelectRecorder(int index) {
        profile.selected=index;
        page=0; focus=-1;
        cameras.Clear();
        for(int r=0;r<profile.recorders.Count;r++) {
            if(index>=0 && r!=index) continue;
            var recorder=profile.recorders[r];
            for(int ch=0;ch<recorder.channels;ch++)
                cameras.Add(Tuple.Create(recorder,recorder.startChannel+ch));
        }
        ShowGrid();
    }
    void Manage() {
        var menu=new ContextMenuStrip();
        menu.Items.Add("All NVRs", null, delegate { SelectRecorder(-1); profile.Save(); });
        for(int i=0;i<profile.recorders.Count;i++){
            int index=i;
            var item=new ToolStripMenuItem(profile.recorders[i].name);
            item.DropDownItems.Add("View",null,delegate { SelectRecorder(index); profile.Save(); });
            item.DropDownItems.Add("Edit",null,delegate { Edit(index); });
            item.DropDownItems.Add("Remove",null,delegate {
                if(MessageBox.Show("Remove "+item.Text+" and its saved login?","Remove NVR",MessageBoxButtons.YesNo)!=DialogResult.Yes) return;
                profile.recorders.RemoveAt(index); SelectRecorder(-1); profile.Save();
            });
            menu.Items.Add(item);
        }
        menu.Items.Add("+ Add NVR",null,delegate { Edit(-1); });
        menu.Closed+=delegate { BeginInvoke(new Action(menu.Dispose)); };
        menu.Show(bar, new Point(Math.Min(bar.Width-200, 540), bar.Height));
    }
    readonly int[] streams = new int[16];
    readonly int[] misses = new int[16];
    readonly uint[] frames = new uint[16];
    readonly Panel[] tiles = new Panel[16];
    readonly Label[] labels = new Label[16];
    readonly Panel grid = new Panel { Dock = DockStyle.Fill };
    readonly FlowLayoutPanel bar = new FlowLayoutPanel { Dock = DockStyle.Top, Height = 46, WrapContents = false, Padding = new Padding(5) };
    readonly Label status = new Label { AutoSize = true, Padding = new Padding(8,8,0,0) };
    readonly Timer timer = new Timer { Interval = 2000 };
    bool busy;
    int Count { get { return focus < 0 ? Math.Min(profile.layout,cameras.Count-page*profile.layout) : 1; } }
    int Index(int i) { return focus < 0 ? page*profile.layout+i : focus; }
    int Channel(int i) { return cameras[Index(i)].Item2; }
    Settings Recorder(int i) { return cameras[Index(i)].Item1; }
    void ButtonFor(string name, Action click) {
        var b = new Button { Text = name, AutoSize = true, MinimumSize = new Size(42,30), Width = 42, FlatStyle = FlatStyle.Flat, BackColor = Color.FromArgb(35,48,64) };
        b.FlatAppearance.BorderSize = 0;
        b.Click += delegate { if (!busy) click(); };
        bar.Controls.Add(b);
    }
    Viewer() {
        Text = "JMS CCTV Lite";
        WindowState = FormWindowState.Maximized;
        MinimumSize = new Size(840,520);
        Font = new Font("Segoe UI",10);
        BackColor = Color.FromArgb(12,19,28);
        ForeColor = Color.White;
        KeyPreview = true;
        Controls.Add(grid); Controls.Add(bar);
        bar.Controls.Add(new Label { Text = "JMS CCTV Lite", AutoSize = true, Padding = new Padding(6,8,12,0), ForeColor = Color.Turquoise });
        foreach (int n in new int[]{1,4,9,16}) ButtonFor(n.ToString(), delegate { profile.layout = n; profile.Save(); focus = -1; page = 0; ShowGrid(); });
        ButtonFor("Prev",delegate { MovePage(-1); });
        ButtonFor("Next",delegate { MovePage(1); });
        ButtonFor("Grid",Back);
        ButtonFor("Full screen",Full);
        ButtonFor("NVRs",Manage);
        ButtonFor("Retry",delegate { Stop(); Logout(); ShowGrid(); });
        bar.Controls.Add(status);
        for(int i=0;i<16;i++){
            int index = i;
            streams[i] = -1;
            tiles[i] = new Panel { BackColor = Color.Black };
            labels[i] = new Label { BackColor = Color.FromArgb(24,36,50), TextAlign = ContentAlignment.MiddleLeft };
            grid.Controls.Add(tiles[i]); grid.Controls.Add(labels[i]);
            MouseEventHandler open = delegate { if (!busy) { focus = focus < 0 ? page*profile.layout+index : -1; ShowGrid(); } };
            tiles[i].MouseDoubleClick += open; labels[i].MouseDoubleClick += open;
        }
        grid.Resize += delegate { Arrange(); };
        KeyDown += delegate(object sender, KeyEventArgs e) {
            if (busy) return;
            if (e.KeyCode == Keys.F11) Full();
            if (e.KeyCode == Keys.Escape) { if (focus >= 0) Back(); else if(!bar.Visible) Full(); }
            if (e.KeyCode == Keys.Right) MovePage(1);
            if (e.KeyCode == Keys.Left) MovePage(-1);
        };
        timer.Tick += delegate { Check(); };
        Shown += delegate {
            try { if(File.Exists(file)) profile=Profile.Load(File.ReadAllText(file)); }
            catch { MessageBox.Show("Cannot load saved NVRs. Check settings.json."); Close(); return; }
            SelectRecorder(profile.selected);
            if (cameras.Count==0) Edit(-1);
        };
        FormClosing += delegate(object sender, FormClosingEventArgs e) {
            if (busy) { e.Cancel = true; return; }
            Stop(); Logout();
        };
    }
    void Full() {
        bool full = bar.Visible;
        bar.Visible = !full;
        WindowState = FormWindowState.Normal;
        FormBorderStyle = full ? FormBorderStyle.None : FormBorderStyle.Sizable;
        WindowState = FormWindowState.Maximized;
    }
    void Back() { if (focus >= 0) { focus = -1; ShowGrid(); } }
    void MovePage(int direction) {
        if(cameras.Count==0) return;
        if (focus >= 0) { focus = (focus+direction+cameras.Count)%cameras.Count; page = focus/profile.layout; }
        else { int pages = (cameras.Count+profile.layout-1)/profile.layout; page = (page+direction+pages)%pages; }
        ShowGrid();
    }
    void Arrange() {
        int side = focus < 0 ? (int)Math.Sqrt(profile.layout) : 1;
        int w = grid.Width/side, h = grid.Height/side;
        for(int i=0;i<16;i++){
            tiles[i].Visible = labels[i].Visible = i<Count;
            if(i>=Count) continue;
            int x = i%side*w, y = i/side*h;
            tiles[i].SetBounds(x+2,y+2,w-4,h-27);
            labels[i].SetBounds(x+2,y+h-25,w-4,23);
        }
    }
    void Stop() {
        timer.Stop();
        for(int i=0;i<16;i++) {
            if(streams[i]>=0) NET_DVR_StopRealPlay(streams[i]);
            streams[i]=-1; frames[i]=0;
        }
    }
    void Logout() {
        foreach(var session in sessions.Values) if(session.login>=0) NET_DVR_Logout(session.login);
        sessions.Clear();
    }
    static Session Login(Settings cfg) {
        var session=new Session();
        try {
            var info=new byte[1024];
            session.login=NET_DVR_Login_V30(cfg.ip,cfg.port,cfg.user,cfg.Password(),info);
            if(session.login<0) session.error="Login error "+NET_DVR_GetLastError();
            session.offset=info[52]==0 && info[66]>1 && cfg.startChannel<info[66] ? info[66]-1 : 0;
        } catch(CryptographicException) { session.error="Re-enter password"; }
        return session;
    }
    string NameFor(int i) {
        var cfg=Recorder(i);
        var names = (cfg.names ?? "").Split('\n');
        int n = Channel(i)-cfg.startChannel;
        return "  "+(profile.recorders.Count>1 ? cfg.name+" / " : "")+(n<names.Length && names[n].Trim()!="" ? names[n].Trim() : "Camera "+Channel(i));
    }
    void Start(int i) {
        misses[i]=0; frames[i]=0;
        // x86 NET_DVR_PREVIEWINFO uses a 32-bit HWND and nonblocking preview.
        var preview = new int[128];
        var session=sessions[Recorder(i)];
        if(session.login<0) { labels[i].Text=NameFor(i)+"   "+session.error; return; }
        preview[0] = Channel(i)+session.offset;
        preview[1] = focus>=0 || profile.layout==1 ? 0 : 1;
        preview[3] = tiles[i].Handle.ToInt32();
        streams[i] = NET_DVR_RealPlay_V40(session.login,preview,IntPtr.Zero,IntPtr.Zero);
        labels[i].Text = NameFor(i)+(streams[i]<0 ? "   Error "+NET_DVR_GetLastError() : "   Connecting...");
    }
    async void ShowGrid() {
        Stop(); Arrange();
        var visible=Enumerable.Range(0,Count).Select(Recorder).Distinct().ToList();
        foreach(var cfg in sessions.Keys.Except(visible).ToList()){
            if(sessions[cfg].login>=0) NET_DVR_Logout(sessions[cfg].login);
            sessions.Remove(cfg);
        }
        if(Count==0) { Text="JMS CCTV Lite"; status.Text="Add an NVR"; return; }
        busy=true; status.Text="Connecting...";
        try {
            var tasks=visible.Select(async cfg => {
                if(!sessions.ContainsKey(cfg)) sessions[cfg]=await Task.Run(()=>Login(cfg));
                for(int i=0;i<Count;i++) if(Recorder(i)==cfg) Start(i);
            }).ToArray();
            await Task.WhenAll(tasks);
            timer.Start();
        } finally { busy=false; }
    }
    void Check() {

        int live=0;
        for(int i=0;i<Count;i++){
            int port=streams[i]<0 ? -1 : NET_DVR_GetRealPlayerIndex(streams[i]);
            uint now=port<0 ? 0 : PlayM4_GetPlayedFrames(port);
            if(now!=frames[i] && now!=0 && now!=uint.MaxValue) {
                misses[i]=0; live++; labels[i].ForeColor=Color.Aquamarine; labels[i].Text=NameFor(i);
            } else {
                labels[i].ForeColor=Color.Orange;
                if(streams[i]>=0) labels[i].Text=NameFor(i)+"   Waiting";
                if(++misses[i]>=6) {
                    if(streams[i]>=0) NET_DVR_StopRealPlay(streams[i]);
                    Start(i);
                    continue;
                }
            }
            frames[i]=now;
        }
        status.Text=live+" / "+Count+" live";
        int pages=(cameras.Count+profile.layout-1)/profile.layout;
        string title="JMS CCTV Lite - "+status.Text+" - Page "+(page+1)+"/"+pages;
        if(Text!=title) Text=title;
    }
    void Edit(int index) {
        var cfg=index<0 ? new Settings { name="NVR "+(profile.recorders.Count+1) } : profile.recorders[index];
        using(var form = new Form { Text="Camera settings", ClientSize=new Size(400,340), StartPosition=FormStartPosition.CenterParent, FormBorderStyle=FormBorderStyle.FixedDialog, MaximizeBox=false, MinimizeBox=false }) {
            var fields = new TextBox[7];
            string[] captions={"Recorder address","Server port","Username","Password","Camera count","First channel","NVR name"};
            string[] values={cfg.ip,cfg.port.ToString(),cfg.user,"",cfg.channels.ToString(),cfg.startChannel.ToString(),cfg.name};
            for(int i=0;i<7;i++){
                form.Controls.Add(new Label { Text=captions[i], Left=14, Top=18+i*35, Width=140 });
                fields[i]=new TextBox { Text=values[i], Left=160, Top=15+i*35, Width=220, UseSystemPasswordChar=i==3 };
                form.Controls.Add(fields[i]);
            }
            form.Controls.Add(new Label { Text="Leave password blank to keep the saved password.", Left=14,Top=260,Width=370 });
            var save=new Button { Text="Save", Left=280,Top=295,Width=100 };
            form.Controls.Add(save); form.AcceptButton=save;
            save.Click+=delegate {
                ushort port; int count, start;
                if(!ushort.TryParse(fields[1].Text,out port)||port==0||!int.TryParse(fields[4].Text,out count)||count<1||count>128||
                   !int.TryParse(fields[5].Text,out start)||start<1||start>999||fields[0].Text.Trim()==""||fields[2].Text.Trim()==""||
                   (fields[3].Text=="" && (cfg.secret=="" || fields[0].Text.Trim()!=cfg.ip || port!=cfg.port))) {
                    MessageBox.Show("Check the fields. Enter a password for a new recorder."); return;
                }
                cfg.ip=fields[0].Text.Trim(); cfg.port=port; cfg.user=fields[2].Text.Trim();
                cfg.channels=count; cfg.startChannel=start;
                cfg.name=fields[6].Text.Trim();
                if(cfg.name.Length==0) cfg.name=cfg.ip;
                cfg.SetPassword(fields[3].Text);
                if(index<0) profile.recorders.Add(cfg);
                profile.selected=-1; profile.Save();
                form.DialogResult=DialogResult.OK;
            };
            if(form.ShowDialog(this)==DialogResult.OK) { Stop(); Logout(); SelectRecorder(-1); }
        }
    }
    [STAThread] static void Main(string[] args) {
        if(args.Length==1 && args[0]=="--import" && !File.Exists(file)) {
            Console.InputEncoding = new UTF8Encoding(false);
            var s=new JavaScriptSerializer().Deserialize<Settings>(Console.ReadLine());
            s.SetPassword(Console.ReadLine()); new Profile { recorders={s}, layout=s.layout }.Save(); return;
        }
        bool first;
        using(var guard=new System.Threading.Mutex(true,"Local\\JMS.CCTV.Lite",out first)) {
            if(!first) return;
            Application.EnableVisualStyles();
            Directory.SetCurrentDirectory(AppDomain.CurrentDomain.BaseDirectory);
            if(!NET_DVR_Init()) { MessageBox.Show("Camera SDK initialization failed"); return; }
            try { Application.Run(new Viewer()); } finally { NET_DVR_Cleanup(); }
        }
    }
}
