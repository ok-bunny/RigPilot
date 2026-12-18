using System;
using System.Drawing;
using System.Threading.Tasks;
using System.Windows.Forms;

namespace RigPilot.Registration
{
    internal static class Program
    {
        [STAThread]
        private static void Main()
        {
            Application.EnableVisualStyles();
            Application.SetCompatibleTextRenderingDefault(false);
            Application.Run(new RegistrationForm());
        }
    }

    public sealed class RegistrationForm : Form
    {
        private enum FormState { Checking, Ready, Prepared, Installing, CheckFailed, Finished }

        private readonly TextBox controllerAddress = new TextBox();
        private readonly TextBox deviceName = new TextBox();
        private readonly RadioButton newDevice = new RadioButton();
        private readonly RadioButton inheritDevice = new RadioButton();
        private readonly TextBox accessCode = new TextBox();
        private readonly Label codeHint = MakeLabel("");
        private readonly Label statusMessage = MakeLabel("");
        private readonly Button installButton = new Button();
        private readonly Button closeButton = new Button();
        private readonly TableLayoutPanel fields = new TableLayoutPanel();
        private FormState state;

        public RegistrationForm()
        {
            Name = "registrationForm";
            Text = "RigPilot 设备注册";
            Font = SystemFonts.MessageBoxFont;
            AutoScaleDimensions = new SizeF(96F, 96F);
            AutoScaleMode = AutoScaleMode.Dpi;
            StartPosition = FormStartPosition.CenterScreen;
            ClientSize = new Size(550, 465);
            MinimumSize = new Size(420, 340);
            BackColor = SystemColors.Window;

            var scroll = new Panel { Dock = DockStyle.Fill, AutoScroll = true };
            var content = new TableLayoutPanel {
                Dock = DockStyle.Top, AutoSize = true, ColumnCount = 1,
                Padding = new Padding(22, 16, 22, 10)
            };
            content.ColumnStyles.Add(new ColumnStyle(SizeType.Percent, 100));
            var heading = MakeLabel("安装 RigPilot Agent " + GeneratedBuild.AgentVersion);
            heading.Font = new Font(Font.FontFamily, 15F, FontStyle.Bold);
            AddRow(content, heading);
            AddRow(content, MakeLabel("接入后，Agent 将随 Windows 启动。控制端的运维人员可管理这台设备、执行运维命令、重启或关机。"));

            fields.ColumnCount = 2;
            fields.ColumnStyles.Add(new ColumnStyle(SizeType.AutoSize));
            fields.ColumnStyles.Add(new ColumnStyle(SizeType.Percent, 100));
            fields.AutoSize = true;
            fields.Dock = DockStyle.Fill;
            fields.Margin = new Padding(0, 12, 0, 4);
            ConfigureInput(controllerAddress, "controllerAddress", "控制端地址", String.Empty);
            ConfigureInput(deviceName, "deviceName", "设备名称", Environment.MachineName);
            ConfigureInput(accessCode, "accessCode", "一次性接入码", "");
            accessCode.UseSystemPasswordChar = true;
            AddField("控制端地址", controllerAddress);
            AddField("", MakeLabel("填写自己的 HTTPS 地址。构建时已配置信任列表的安装包可填 auto 或留空自动测速。"));
            AddField("设备名称", deviceName);

            newDevice.Name = "newDevice";
            newDevice.Text = "注册新设备";
            newDevice.AutoSize = true;
            inheritDevice.Name = "inheritDevice";
            inheritDevice.Text = "继承已有设备";
            inheritDevice.AutoSize = true;
            var choices = new FlowLayoutPanel {
                AutoSize = true, Dock = DockStyle.Fill, Margin = new Padding(0, 4, 0, 4)
            };
            choices.Controls.Add(newDevice);
            choices.Controls.Add(inheritDevice);
            AddField("接入方式", choices);
            AddField("一次性接入码", accessCode);
            AddRow(content, fields);
            AddRow(content, codeHint);
            newDevice.CheckedChanged += ModeChanged;
            inheritDevice.CheckedChanged += ModeChanged;
            UpdateModeText();

            statusMessage.Name = "statusMessage";
            statusMessage.Margin = new Padding(0, 14, 0, 3);
            AddRow(content, statusMessage);
            scroll.Controls.Add(content);

            var actions = new FlowLayoutPanel {
                Dock = DockStyle.Bottom, AutoSize = true, FlowDirection = FlowDirection.RightToLeft,
                Padding = new Padding(12, 8, 16, 10), BackColor = SystemColors.Control
            };
            ConfigureButton(closeButton, "closeButton", "关闭");
            ConfigureButton(installButton, "installButton", "接入并安装");
            closeButton.Click += delegate { Close(); };
            installButton.Click += OnSubmit;
            actions.Controls.Add(closeButton);
            actions.Controls.Add(installButton);
            Controls.Add(scroll);
            Controls.Add(actions);
            AcceptButton = installButton;
            FormClosing += delegate(object sender, FormClosingEventArgs args) {
                if (state == FormState.Installing && args.CloseReason == CloseReason.UserClosing)
                    args.Cancel = true;
            };
            Shown += async delegate { await InspectAsync(); };
            SetState(FormState.Checking);
            SetStatus("正在检查本机安装…", false);
        }

        private static Label MakeLabel(string text)
        {
            return new Label {
                Text = text, AutoSize = true, UseMnemonic = false, Dock = DockStyle.Fill,
                TextAlign = ContentAlignment.MiddleLeft, Margin = new Padding(0, 4, 0, 4)
            };
        }

        private static void AddRow(TableLayoutPanel table, Control control)
        {
            int row = table.RowCount++;
            table.RowStyles.Add(new RowStyle(SizeType.AutoSize));
            table.Controls.Add(control, 0, row);
        }

        private void AddField(string text, Control control)
        {
            int row = fields.RowCount++;
            fields.RowStyles.Add(new RowStyle(SizeType.AutoSize));
            Label label = MakeLabel(text);
            label.Margin = new Padding(0, 4, 14, 4);
            fields.Controls.Add(label, 0, row);
            fields.Controls.Add(control, 1, row);
        }

        private static void ConfigureInput(TextBox box, string name, string label, string value)
        {
            box.Name = name;
            box.AccessibleName = label;
            box.Text = value;
            box.Dock = DockStyle.Fill;
            box.Margin = new Padding(0, 5, 0, 5);
        }

        private static void ConfigureButton(Button button, string name, string text)
        {
            button.Name = name;
            button.Text = text;
            button.AutoSize = true;
            button.MinimumSize = new Size(86, 32);
            button.Padding = new Padding(6, 0, 6, 0);
            button.UseVisualStyleBackColor = true;
        }

        private void ModeChanged(object sender, EventArgs e)
        {
            if (!((RadioButton)sender).Checked) return;
            accessCode.Clear();
            UpdateModeText();
            if (state == FormState.Ready) SetStatus("", false);
        }

        private void UpdateModeText()
        {
            if (inheritDevice.Checked) {
                codeHint.Text = "请填写控制端为原设备生成的继承码。继承成功后，旧设备的原凭据会失效。";
                installButton.Text = "继承并安装";
            } else if (newDevice.Checked) {
                codeHint.Text = "请填写控制端为新设备生成的一次性注册码。";
                installButton.Text = "注册并安装";
            } else {
                codeHint.Text = "请选择接入方式，填入控制端生成的一次性码。";
                installButton.Text = "接入并安装";
            }
        }

        private void SetStatus(string text, bool error)
        {
            statusMessage.Text = text;
            statusMessage.AccessibleName = text;
            statusMessage.ForeColor = error && !SystemInformation.HighContrast
                ? Color.Firebrick : SystemColors.WindowText;
        }

        private void SetState(FormState next)
        {
            state = next;
            fields.Enabled = state == FormState.Ready;
            fields.Visible = state != FormState.Finished && state != FormState.Prepared;
            codeHint.Visible = fields.Visible;
            installButton.Visible = state != FormState.Finished;
            installButton.Enabled = state == FormState.Ready || state == FormState.Prepared || state == FormState.CheckFailed;
            closeButton.Enabled = state != FormState.Installing;
            if (state == FormState.CheckFailed) installButton.Text = "重新检查";
            if (state == FormState.Prepared) installButton.Text = "继续安装";
            if (state == FormState.Installing) installButton.Text = "正在安装…";
            if (state == FormState.Ready) UpdateModeText();
            AcceptButton = state == FormState.Finished ? closeButton : installButton;
        }

        private async Task InspectAsync()
        {
            SetState(FormState.Checking);
            SetStatus("正在检查本机安装…", false);
            try {
                var inspection = await Task.Run(delegate {
                    string current = RegistrationInstaller.Inspect();
                    bool prepared = current == null && RegistrationInstaller.HasPreparedIdentity();
                    return new { Current = current, Prepared = prepared,
                        Saved = current == null && !prepared ? RegistrationInstaller.SavedContact() : null };
                });
                if (IsDisposed) return;
                if (inspection.Current != null) {
                    SetState(FormState.Finished);
                    SetStatus(inspection.Current, false);
                    closeButton.Focus();
                } else if (inspection.Prepared) {
                    SetState(FormState.Prepared);
                    SetStatus("本机已保存接入身份，可继续安装并启用开机启动。", false);
                    installButton.Focus();
                } else {
                    SetState(FormState.Ready);
                    if (inspection.Saved != null) {
                        controllerAddress.Text = inspection.Saved.Address;
                        deviceName.Text = inspection.Saved.Name;
                        SetStatus("已恢复上次接入的地址和设备名。重试会沿用该节点。", false);
                    } else SetStatus("", false);
                }
            } catch (Exception error) {
                if (IsDisposed) return;
                SetState(FormState.CheckFailed);
                SetStatus("无法检查本机安装。" + error.Message, true);
            }
        }

        private bool Reject(Control field, string explanation)
        {
            SetStatus(explanation, true);
            field.Focus();
            return false;
        }

        private bool ValidateEntry(string url, string name, string token)
        {
            if (!RegistrationInstaller.Automatic(url) && !RegistrationInstaller.ValidController(url))
                return Reject(controllerAddress, "请填写控制端的 HTTPS 地址。本机回环地址也支持 HTTP。");
            if (name.Length == 0 || name.Length > 80)
                return Reject(deviceName, "请填写 1 至 80 个字符的设备名称。");
            if (!newDevice.Checked && !inheritDevice.Checked)
                return Reject(newDevice, "请选择注册新设备或继承已有设备。");
            if (token.Length < 20 || token.Length > 256)
                return Reject(accessCode, "请粘贴控制端生成的完整一次性码。");
            return true;
        }

        private async void OnSubmit(object sender, EventArgs e)
        {
            if (state == FormState.CheckFailed) { await InspectAsync(); return; }
            bool prepared = state == FormState.Prepared;
            if (state != FormState.Ready && !prepared) return;
            string url = prepared ? "" : controllerAddress.Text.Trim();
            string name = prepared ? "" : deviceName.Text.Trim();
            string token = prepared ? "" : accessCode.Text.Trim();
            if (!prepared && !ValidateEntry(url, name, token)) return;
            bool inherit = !prepared && inheritDevice.Checked;
            Func<string, string> mask = message => token.Length == 0 ? message : message.Replace(token, "••••");
            accessCode.Clear();
            SetState(FormState.Installing);
            if (prepared) {
                fields.Visible = codeHint.Visible = false;
            }
            SetStatus("正在安装，请等待操作完成。", false);
            IProgress<string> progress = new Progress<string>(delegate(string message) {
                if (!IsDisposed && state == FormState.Installing && !String.IsNullOrEmpty(message))
                    SetStatus(mask(message), false);
            });
            string failure;
            try {
                string result = await Task.Run(() => RegistrationInstaller.Install(url, name, inherit, token, progress.Report));
                SetState(FormState.Finished);
                SetStatus(mask(result), false);
                closeButton.Focus();
                return;
            } catch (Exception error) {
                failure = mask(error.Message);
            }
            await InspectAsync();
            if (!IsDisposed) {
                string detail = statusMessage.Text;
                SetStatus(failure + (detail.Length == 0 ? "" : Environment.NewLine + detail), true);
                if (state == FormState.Ready) accessCode.Focus();
            }
        }
    }
}
