const bcrypt = require("bcryptjs");
const jwt = require("jsonwebtoken");
const { query } = require("../config/db");
const { publicServerUrl } = require("../utils/publicUrl");

const JWT_SECRET = process.env.JWT_SECRET || 'jdf_6bhfn8+_aj&8Pyjhbf';

exports.register = async (req, res) => {
    try {
        const { first_name, last_name, username, password, email, role, category, status } = req.body;

        if (!first_name || !last_name || !username || !password || !email) {
            return res.status(400).json({ status: false, message: "All fields are required" });
        }
        if (!category || !role) return res.status(400).json({ status: false, message: "Please select role & category" });

        const existingUser = await query(
            `SELECT * FROM Admin WHERE (username = $1 OR email = $2) AND category = $3`,
            [username, email, category]
        );

        if (existingUser.length > 0) {
            return res.status(409).json({
                status: false,
                message: `Username or email already in use in ${category} category`
            });
        }

        const saltRounds = 10;
        const hashedPassword = await bcrypt.hash(password, saltRounds);

        const result = await query(
            `INSERT INTO Admin (first_name, last_name, username, password, email, role, category, status, created_at, updated_at)
             VALUES ($1, $2, $3, $4, $5, $6, $7,$8, NOW(), NOW())
             RETURNING id, first_name, last_name, username, email, role, category, status`,
            [first_name, last_name, username, hashedPassword, email, role, category, status]
        );

        const user = result[0];

        const token = jwt.sign(
            { id: user.id, username: user.username, role: role, category: category },
            JWT_SECRET,
            { expiresIn: "1d" }
        );

        res.status(201).json({
            status: true,
            message: "Admin registered successfully",
            user,
            token
        });

    } catch (error) {
        console.error(error);
        res.status(500).json({ status: false, message: "Error while registering a admin", error: error.message });
    }
};


exports.login = async (req, res) => {
    try {
        const { username, password, category } = req.body;

        if (!username || !password || !category) {
            return res.status(400).json({
                status: false,
                message: "Username, password, and category are required"
            });
        }

        // 1. First search in Admin table (case-insensitive username/email & category)
        let result = await query(
            "SELECT * FROM public.admin WHERE (LOWER(TRIM(username)) = LOWER(TRIM($1)) OR LOWER(TRIM(email)) = LOWER(TRIM($1))) AND LOWER(TRIM(category)) = LOWER(TRIM($2))",
            [username, category]
        );

        let userSource = 'admin';

        // 2. If not found in Admin table, search in Driver / User Master table
        if (result.length === 0) {
            result = await query(
                `SELECT * FROM public.driver 
                 WHERE (LOWER(TRIM(username)) = LOWER(TRIM($1)) OR LOWER(TRIM(email)) = LOWER(TRIM($1)) OR mobile = $1) 
                   AND LOWER(TRIM(category)) = LOWER(TRIM($2))`,
                [username, category]
            );
            userSource = 'driver';
        }

        if (result.length === 0) {
            // Check if user exists under a different category
            const catCheck = await query(
                `SELECT category FROM public.admin WHERE LOWER(TRIM(username)) = LOWER(TRIM($1)) OR LOWER(TRIM(email)) = LOWER(TRIM($1))
                 UNION
                 SELECT category FROM public.driver WHERE LOWER(TRIM(username)) = LOWER(TRIM($1)) OR LOWER(TRIM(email)) = LOWER(TRIM($1)) OR mobile = $1`,
                [username]
            );
            if (catCheck.length > 0) {
                return res.status(401).json({
                    status: false,
                    message: `Category mismatch: This user is registered under '${catCheck[0].category}'. Please select '${catCheck[0].category}'.`
                });
            }
            return res.status(401).json({
                status: false,
                message: `Invalid credentials for category: ${category}`
            });
        }

        const user = result[0];

        // Check active status
        const isActive = user.status === true || user.status === 'true' || user.status === 'active' || user.status === 1;
        if (!isActive) {
            return res.status(403).json({ status: false, message: "Inactive user account. Contact admin" });
        }

        // Verify password with bcrypt
        const isMatch = await bcrypt.compare(password, user.password);
        if (!isMatch) {
            return res.status(401).json({ status: false, message: "Invalid username or password" });
        }

        // Fetch role permissions (case-insensitive)
        const rolePermissionsResult = await query(
            "SELECT permissions FROM public.user_roles WHERE LOWER(TRIM(role_name)) = LOWER(TRIM($1)) AND LOWER(TRIM(category)) = LOWER(TRIM($2))",
            [user.role, user.category]
        );

        if (rolePermissionsResult.length === 0) {
            return res.status(404).json({ status: false, message: `Role '${user.role}' not found for category '${user.category}'` });
        }

        let permissions = rolePermissionsResult[0].permissions;
        if (typeof permissions === 'string') {
            try { permissions = JSON.parse(permissions); } catch (_) {}
        }

        // Update last login
        if (userSource === 'admin') {
            await query("UPDATE public.admin SET last_login = CURRENT_TIMESTAMP WHERE id = $1", [user.id]).catch(() => {});
        }

        // Log successful login
        const fullName = userSource === 'admin'
            ? `${user.first_name || ''} ${user.last_name || ''}`.trim() || user.username
            : user.fullname || user.username;

        await query(
            `INSERT INTO public.user_login_logs (username, fullname, role, category) 
             VALUES ($1, $2, $3, $4)`,
            [user.username, fullName, user.role, user.category]
        ).catch(err => console.error("Error logging admin login:", err));

        // Fetch location_id (if exists)
        let location_id = null;
        if (userSource === 'admin') {
            const locRes = await query("SELECT id FROM public.source_location WHERE admin_id = $1 LIMIT 1", [user.id]);
            location_id = locRes.length > 0 ? locRes[0].id : null;
        } else {
            location_id = user.plant_id || user.location_id || null;
        }

        user.location_id = location_id;

        // JWT token includes user details and source
        const token = jwt.sign(
            { id: user.id, username: user.username, role: user.role, category: user.category, source: userSource },
            JWT_SECRET,
            { expiresIn: "12h" }
        );

        delete user.password;

        res.status(200).json({
            status: true,
            message: "Login successful",
            user,
            permissions,
            token
        });

    } catch (error) {
        console.error("Error during login:", error);
        res.status(500).json({
            status: false,
            message: "Error during login",
            error: error.message
        });
    }
};


exports.getMyPermissions = async (req, res) => {
    try {
        const authHeader = req.headers['authorization'];
        const token = authHeader && authHeader.split(' ')[1];

        if (!token) {
            return res.status(401).json({ status: false, message: "No token provided" });
        }

        let decoded;
        try {
            decoded = jwt.verify(token, JWT_SECRET);
        } catch (err) {
            return res.status(401).json({ status: false, message: "Invalid or expired token" });
        }

        // Fetch user from admin table first, then driver table
        let userResult = await query(
            "SELECT role, category FROM public.admin WHERE id = $1",
            [decoded.id]
        );

        if (userResult.length === 0) {
            userResult = await query(
                "SELECT role, category FROM public.driver WHERE id = $1",
                [decoded.id]
            );
        }

        if (userResult.length === 0) {
            return res.status(404).json({ status: false, message: "User not found" });
        }

        const { role, category } = userResult[0];

        // Fetch CURRENT permissions for this role (case-insensitive)
        const roleResult = await query(
            "SELECT permissions FROM public.user_roles WHERE LOWER(TRIM(role_name)) = LOWER(TRIM($1)) AND LOWER(TRIM(category)) = LOWER(TRIM($2))",
            [role, category]
        );

        if (roleResult.length === 0) {
            return res.status(404).json({ status: false, message: "Role not found" });
        }

        let permissions = roleResult[0].permissions;

        if (typeof permissions === 'string') {
            try { permissions = JSON.parse(permissions); } catch (_) {}
        }

        return res.status(200).json({ status: true, permissions });

    } catch (error) {
        console.error("Error fetching permissions:", error);
        res.status(500).json({ status: false, message: "Error fetching permissions", error: error.message });
    }
};


exports.getAll = async (req, res) => {
    try {
        const { category } = req.params;
        let queryText, queryParams = [];

        if (category) {
            queryText = "SELECT * FROM public.admin WHERE category = $1 ORDER BY created_at DESC;";
            queryParams = [category];
        }
        else {
            queryText = "SELECT * FROM public.admin ORDER BY created_at DESC;";
        }

        const result = await query(queryText, queryParams);

        if (result.length === 0)
            return res.status(404).json({ status: false, message: category ? `No admins found for category: ${category}` : "No admins found" });

        res.status(200).json({ status: true, category: category || "all", count: result.length, data: result });

    }
    catch (error) {
        console.error("Error fetching admins:", error);
        res.status(500).json({ status: false, message: "Error while fetching admins", error: error.message });
    }
};



exports.getAvailableAdmin = async (req, res) => {
    try {
        // Fetch all admins
        const admins = await query(
            "SELECT * FROM public.admin WHERE category = $1 ORDER BY created_at DESC;",
            ['Wagon']
        );


        if (admins.length === 0) {
            return res.status(404).json({ status: false, message: "No admins found" });
        }

        // Fetch all admin_ids from source_location
        const usedAdmins = await query(`
            SELECT admin_id 
            FROM source_location
            WHERE admin_id IS NOT NULL;
        `);

        const usedAdminIds = new Set(usedAdmins.map(a => a.admin_id));

        // Append isAvail flag
        const result = admins.map(admin => ({
            ...admin,
            isAvail: !usedAdminIds.has(admin.id)
        }));

        res.status(200).json({ status: true, data: result });
    } catch (error) {
        console.log(error);
        res.status(500).json({ status: false, message: "Error while fetching admins", error: error.message });
    }
};



exports.updateAdmin = async (req, res) => {
    try {
        const { first_name, last_name, username, password, email, role, status, category } = req.body;
        const { id } = req.params;

        console.log(req.body)

        if (!id) {
            return res.status(400).json({ status: false, message: "Admin ID is required" });
        }

        // ✅ Fetch existing record to compare
        const existingAdmin = await query("SELECT * FROM public.admin WHERE id = $1", [id]);
        if (existingAdmin.length === 0) {
            return res.status(404).json({ status: false, message: "Admin not found" });
        }

        const admin = existingAdmin[0];

        // ✅ Check for duplicate username or email within same category
        if (username) {
            const userCheck = await query(
                "SELECT * FROM public.admin WHERE username = $1 AND category = $2 AND id != $3",
                [username, admin.category, id]
            );
            if (userCheck.length > 0) {
                return res.status(409).json({ status: false, message: "Username already in use in this category" });
            }
        }

        if (email) {
            const emailCheck = await query(
                "SELECT * FROM public.admin WHERE email = $1 AND category = $2 AND id != $3",
                [email, admin.category, id]
            );
            if (emailCheck.length > 0) {
                return res.status(409).json({ status: false, message: "Email already in use in this category" });
            }
        }

        // ✅ Hash password only if provided
        let hashedPassword = admin.password;
        if (password) {
            const saltRounds = 10;
            hashedPassword = await bcrypt.hash(password, saltRounds);
        }

        // ✅ Use COALESCE to update only if new values are provided
        const sql = `
            UPDATE public.admin
            SET
                first_name = COALESCE($1, first_name),
                last_name  = COALESCE($2, last_name),
                username   = COALESCE($3, username),
                password   = COALESCE($4, password),
                email      = COALESCE($5, email),
                role       = COALESCE($6, role),
                category   = COALESCE($7, category),
                status     = COALESCE($8, status),
                updated_at = CURRENT_TIMESTAMP
            WHERE id = $9
            RETURNING id, first_name, last_name, username, email, role, category, status, updated_at;
        `;

        const values = [
            first_name || null,
            last_name || null,
            username || null,
            hashedPassword || null,
            email || null,
            role || null,
            category || null,
            status !== undefined ? status : null,
            id
        ];

        const result = await query(sql, values);

        if (result.length === 0) {
            return res.status(404).json({ status: false, message: "Admin not found" });
        }

        const updatedAdmin = result[0];
        res.status(200).json({
            status: true,
            message: "Admin updated successfully",
            data: updatedAdmin
        });
    } catch (error) {
        console.error("Error updating admin:", error);
        res.status(500).json({ status: false, message: "Error while updating admin", error: error.message });
    }
};

exports.changePassword = async (req, res) => {
    try {
        const { currentPassword, newPassword } = req.body;
        const { id } = req.params;

        if (!id) {
            return res.status(400).json({ status: false, message: "User ID is required" });
        }
        if (!currentPassword || !newPassword) {
            return res.status(400).json({ status: false, message: "Current password and new password are required" });
        }

        // Check admin table first, then driver table (role-based/mobile users)
        let user = null;
        let userTable = null;

        const adminRows = await query("SELECT * FROM public.admin WHERE id = $1", [id]);
        if (adminRows.length > 0) {
            user = adminRows[0];
            userTable = "public.admin";
        } else {
            const driverRows = await query("SELECT * FROM public.driver WHERE id = $1", [id]);
            if (driverRows.length > 0) {
                user = driverRows[0];
                userTable = "public.driver";
            }
        }

        if (!user) {
            return res.status(404).json({ status: false, message: "User not found" });
        }

        const isMatch = await bcrypt.compare(currentPassword, user.password);
        if (!isMatch) {
            return res.status(400).json({ status: false, message: "Incorrect current password" });
        }

        const saltRounds = 10;
        const hashedPassword = await bcrypt.hash(newPassword, saltRounds);

        await query(
            `UPDATE ${userTable} SET password = $1, updated_at = CURRENT_TIMESTAMP WHERE id = $2`,
            [hashedPassword, id]
        );

        res.status(200).json({
            status: true,
            message: "Password updated successfully"
        });
    } catch (error) {
        console.error("Error in changePassword:", error);
        res.status(500).json({
            status: false,
            message: "Error while changing password",
            error: error.message
        });
    }
};

exports.deleteAdmin = async (req, res) => {
    try {
        const { id } = req.params;

        if (!id) {
            return res.status(400).json({ status: false, message: "Admin ID is required" });
        }

        const existingAdmin = await query("SELECT * FROM public.admin WHERE id = $1", [id]);
        if (existingAdmin.length === 0) {
            return res.status(404).json({ status: false, message: "Admin not found" });
        }

        // Prevent deletion of primary admin user
        if (existingAdmin[0].username === 'admin') {
            return res.status(400).json({
                status: false,
                message: "Primary admin user cannot be deleted."
            });
        }

        // Unlink admin from source_location if assigned
        await query("UPDATE public.source_location SET admin_id = NULL WHERE admin_id = $1", [id]);

        await query("DELETE FROM public.admin WHERE id = $1", [id]);

        res.status(200).json({
            status: true,
            message: "Moderator deleted successfully"
        });
    } catch (error) {
        console.error("Error in deleteAdmin:", error);
        res.status(500).json({
            status: false,
            message: "Error while deleting moderator",
            error: error.message
        });
    }
};











// New function for Loading Status
exports.getLoadingStatus = async (req, res) => {
    try {
        // Query to get SAP Code, Number of Loads, and Total Quantity
        const result = await query(`
            SELECT
                sa.sap_code,
                COUNT(dc.id) AS no_of_load,
                SUM(
                    COALESCE(
                        (SELECT SUM((material_item->>'quantity')::numeric)
                         FROM jsonb_array_elements(dc.materials) AS material_item), 0
                    )
                ) AS total_qty
            FROM
                delivery_challan dc
            JOIN
                shipping_address sa ON dc.ship_to__id = sa.id
            GROUP BY
                sa.sap_code
            ORDER BY
                sa.sap_code;
        `);

        if (result.length === 0) {
            return res.status(200).json({ status: true, message: "No loading status data found", data: [] });
        }

        res.status(200).json({ status: true, data: result });

    } catch (error) {
        console.error('Error fetching loading status:', error);
        res.status(500).json({ status: false, message: "Error while fetching loading status", error: error.message });
    }
};

exports.getDashboardSummary = async (req, res) => {
    try {
        const result = await query(`
            SELECT
                (SELECT COUNT(id) FROM po) AS "totalMasters",
                (SELECT COUNT(id) FROM po) AS "totalPoCount",
                (
                    SELECT COALESCE(SUM((material_item->>'quantity')::numeric), 0)
                    FROM po, jsonb_array_elements(materials) AS material_item
                ) AS "totalMaterialValue",
                (SELECT COUNT(id) FROM delivery_challan WHERE status = 1 OR status = 2) AS "inProgressCount",
                (SELECT COUNT(id) FROM delivery_challan WHERE status = 3) AS "finishedCount"
        `);

        const summaryData = result[0];

        res.status(200).json({
            status: true,
            data: summaryData
        });

    } catch (error) {
        console.error('Error fetching dashboard summary:', error);
        res.status(500).json({ status: false, message: "Error while fetching dashboard summary", error: error.message });
    }
};

exports.getMonthlyPoSummary = async (req, res) => {
    try {
        const result = await query(`
            WITH monthly_po AS (
                SELECT
                    TO_CHAR(p.created_at, 'Mon') AS month,
                    EXTRACT(MONTH FROM p.created_at) AS month_num,
                    COALESCE(SUM((material_item->>'quantity')::numeric), 0) AS master_value,
                    COUNT(p.id) AS po_count
                FROM
                    po p,
                    jsonb_array_elements(p.materials) AS material_item
                WHERE
                    EXTRACT(YEAR FROM p.created_at) = EXTRACT(YEAR FROM CURRENT_DATE)
                GROUP BY
                    month, month_num
            ), monthly_dc AS (
                SELECT
                    TO_CHAR(dc.created_at, 'Mon') AS month,
                    EXTRACT(MONTH FROM dc.created_at) AS month_num,
                    COALESCE(SUM((material_item_dc->>'quantity')::numeric), 0) AS total_value
                FROM
                    delivery_challan dc,
                    jsonb_array_elements(dc.materials) AS material_item_dc
                WHERE
                    EXTRACT(YEAR FROM dc.created_at) = EXTRACT(YEAR FROM CURRENT_DATE)
                GROUP BY
                    month, month_num
            ), all_months AS (
                SELECT generate_series(1, 12) AS month_num
            )
            SELECT
                TO_CHAR(MAKE_DATE(EXTRACT(YEAR FROM CURRENT_DATE)::int, am.month_num::int, 1), 'Mon') AS month,
                am.month_num,
                COALESCE(mp.master_value, 0) AS "masterValue",
                COALESCE(mdc.total_value, 0) AS "totalValue",
                COALESCE(mp.po_count, 0) AS "poCount"
            FROM
                all_months am
            LEFT JOIN
                monthly_po mp ON am.month_num = mp.month_num
            LEFT JOIN
                monthly_dc mdc ON am.month_num = mdc.month_num
            ORDER BY
                am.month_num;
        `);

        res.status(200).json({
            status: true,
            data: result
        });

    } catch (error) {
        console.error('Error fetching monthly PO summary:', error);
        res.status(500).json({ status: false, message: "Error while fetching monthly PO summary", error: error.message });
    }
};

exports.getProjectStatusSummary = async (req, res) => {
    try {
        const result = await query(`
            SELECT
                COUNT(CASE WHEN status = 1 THEN 1 END) AS "inProgress",
                COUNT(CASE WHEN status = 3 THEN 1 END) AS "finished",
                COUNT(CASE WHEN status = 2 THEN 1 END) AS "unfinished"
            FROM
                delivery_challan;
        `);

        const projectStatusData = result[0];

        res.status(200).json({
            status: true,
            data: projectStatusData
        });

    } catch (error) {
        console.error('Error fetching project status summary:', error);
        res.status(500).json({ status: false, message: "Error while fetching project status summary", error: error.message });
    }
};


exports.getTruckStatusSummary = async (req, res) => {
    try {
        const { from, to } = req.query;

        let dateFilter = '';
        if (from && to) {
            dateFilter = `WHERE DATE(p.created_at) BETWEEN '${from}' AND '${to}'`;
        }

        const result2 = await query(`
            SELECT
                p.rr_no,
                p.po_no,
                s.name AS supplier_name,
                (
                    SELECT STRING_AGG(material_item->>'name', ', ')
                    FROM jsonb_array_elements(p.materials::jsonb) AS material_item
                ) AS material_names,
                CASE 
                    WHEN EXISTS (
                        SELECT 1 FROM delivery_challan dc WHERE dc.rr_no = p.rr_no
                    )
                    THEN 
                        CASE 
                            WHEN (
                                SELECT COUNT(*) 
                                FROM jsonb_array_elements(p.materials::jsonb) AS item 
                                WHERE (item->>'qty')::int > 0
                            ) = 0
                            THEN 'completed'
                            ELSE 'pending'
                        END
                    ELSE 'pending'
                END AS status,
                CASE 
                    WHEN EXISTS (
                        SELECT 1 FROM delivery_challan dc WHERE dc.rr_no = p.rr_no
                    )
                    THEN true ELSE false
                END AS arrived,
                true AS loaded
            FROM po p
            JOIN supplier s ON p.supplier__id = s.id
            ${dateFilter}
            ORDER BY p.created_at DESC;
        `);

        const result = await query(`
    SELECT
        p.id,
        p.status,
        p.materials,
        p.rr_no,
        p.po_no,
        s.name AS supplier_name,

        (
            SELECT STRING_AGG(material_item->>'name', ', ')
            FROM jsonb_array_elements(p.materials::jsonb) AS material_item
        ) AS material_names,

        -- TOTAL DC CREATED (LOADED)
        (
            SELECT COUNT(*)
            FROM delivery_challan dc
            WHERE dc.rr_no = p.rr_no
        ) AS loaded,

        -- ARRIVED COUNT
        (
            SELECT COUNT(*)
            FROM delivery_challan dc
            WHERE dc.rr_no = p.rr_no
              AND dc.is_arrived = true
        ) AS arrived,

        -- PENDING = LOADED - ARRIVED
        (
            SELECT COUNT(*)
            FROM delivery_challan dc
            WHERE dc.rr_no = p.rr_no
              AND dc.is_arrived = false
        ) AS pending

    FROM po p
    JOIN supplier s ON p.supplier__id = s.id
    ${dateFilter}
    ORDER BY p.created_at DESC;
`);


        if (!result || result.length === 0) {
            return res.status(200).json({
                status: true,
                message: "No truck status data found",
                data: []
            });
        }

        return res.status(200).json({
            status: true,
            data: result
        });

    } catch (error) {
        console.error('Error fetching truck status summary:', error);
        return res.status(500).json({
            status: false,
            message: "Error while fetching truck status summary",
            error: error.message
        });
    }
};


exports.getAdminSummary = async (req, res) => {
    try {
        const { from, to } = req.query;
        const dateFilter = from && to ? `WHERE DATE(created_at) BETWEEN '${from}' AND '${to}'` : "";

        const summaryQuery = `
            SELECT
                (SELECT COUNT(*) FROM po ${dateFilter}) AS total_pos,
                (SELECT COUNT(*) FROM delivery_challan ${dateFilter}) AS total_delivery_challans,
                (SELECT COUNT(*) FROM delivery_challan ${dateFilter ? `${dateFilter} AND status != 1` : 'WHERE status != 1'}) AS pending_delivery_challans,
                (SELECT COUNT(*) FROM supplier) AS total_suppliers,
                (SELECT COUNT(*) FROM material WHERE status = 1) AS active_materials,
                (SELECT COUNT(*) FROM material) AS total_materials,
                (
                    SELECT COUNT(DISTINCT UPPER(TRIM(truck_no)))
                    FROM delivery_challan
                    WHERE truck_no IS NOT NULL AND TRIM(truck_no) != ''
                    ${from && to ? `AND DATE(created_at) BETWEEN '${from}' AND '${to}'` : ''}
                ) AS trucks_used_today,
                (
                    SELECT COUNT(DISTINCT UPPER(TRIM(truck_no)))
                    FROM delivery_challan
                    WHERE truck_no IS NOT NULL AND TRIM(truck_no) != ''
                    ${from && to ? `AND DATE(created_at) BETWEEN '${from}' AND '${to}'` : ''}
                ) AS trucks_used,
                (
                    SELECT COUNT(*)
                    FROM delivery_challan
                    WHERE truck_no IS NOT NULL AND TRIM(truck_no) != ''
                    ${from && to ? `AND DATE(created_at) BETWEEN '${from}' AND '${to}'` : ''}
                ) AS total_truck_trips
        `;

        // Line Chart: Daily Challan Counts
        let challansOverTimeQuery = `
            SELECT TO_CHAR(created_at, 'YYYY-MM-DD') AS date, COUNT(*) AS count
            FROM delivery_challan
        `;
        if (from && to) {
            challansOverTimeQuery += ` WHERE DATE(created_at) BETWEEN '${from}' AND '${to}'`;
        }
        challansOverTimeQuery += ` GROUP BY date ORDER BY date ASC`;

        // Bar Chart: Challan Count by RR No
        let challansPerRRQuery = `
            SELECT rr_no, COUNT(*) AS count
            FROM delivery_challan
        `;
        if (from && to) {
            challansPerRRQuery += ` WHERE DATE(created_at) BETWEEN '${from}' AND '${to}'`;
        } else {
            challansPerRRQuery += ` WHERE created_at >= CURRENT_DATE - INTERVAL '7 days'`;
        }
        challansPerRRQuery += ` GROUP BY rr_no ORDER BY count DESC LIMIT 5`;

        const [summary] = await query(summaryQuery);
        const challansOverTime = await query(challansOverTimeQuery);
        const challansPerRR = await query(challansPerRRQuery);

        return res.status(200).json({
            status: true,
            message: "Admin summary with chart data fetched successfully.",
            data: {
                summary,
                charts: {
                    challansOverTime,
                    challansPerRR
                }
            }
        });

    } catch (error) {
        console.error("Error while fetching admin summary: ", error);
        res.status(500).json({
            status: false,
            message: "Error while fetching admin dashboard summary",
            error: error.message
        });
    }
};


exports.getFarmActivityReport = async (req, res) => {
  try {

    const farmActivity = await query(`
      SELECT plant,
             COUNT(*)::int entries
      FROM broiler.farm_activity
      GROUP BY plant
      ORDER BY entries DESC
    `);

    const billSupply = await query(`
      SELECT plant,
             COUNT(*)::int entries
      FROM broiler.bill_of_supply_dc
      GROUP BY plant
      ORDER BY entries DESC
    `);

    const shedReady = await query(`
      SELECT plant,
             COUNT(*)::int entries
      FROM broiler.shed_ready
      GROUP BY plant
      ORDER BY entries DESC
    `);

    const issueMedicine = await query(`
      SELECT branch,
             COUNT(*)::int entries
      FROM broiler.issue_medicine_dc
      GROUP BY branch
      ORDER BY entries DESC
    `);

    const summary = {
      farmActivity: (await query(`SELECT COUNT(*)::int total FROM broiler.farm_activity`))[0].total,
      billSupply: (await query(`SELECT COUNT(*)::int total FROM broiler.bill_of_supply_dc`))[0].total,
      shedReady: (await query(`SELECT COUNT(*)::int total FROM broiler.shed_ready`))[0].total,
      issueMedicine: (await query(`SELECT COUNT(*)::int total FROM broiler.issue_medicine_dc`))[0].total
    };

    return res.status(200).json({
      status: true,
      data: {
        summary,
        farmActivity,
        billSupply,
        shedReady,
        issueMedicine
      }
    });

  } catch (error) {
    console.log(error);
    res.status(500).json({
      status: false,
      message: error.message
    });
  }
};

exports.getBroilerDashboardReport = async (req, res) => {
    try {
        const { from, to, period = 'daily' } = req.query;

        // Default to yesterday → today (server local date) if from/to not specified
        let fromDate = from;
        let toDate = to;
        if (!fromDate || !toDate) {
            const ymd = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
            const today = new Date();
            const yesterday = new Date(today);
            yesterday.setDate(today.getDate() - 1);
            if (!fromDate) fromDate = ymd(yesterday);
            if (!toDate) toDate = ymd(today);
        }

        // Fetch plant mapping
        const plantResult = await query("SELECT plant_id, plant_name FROM broiler.plant");
        const plantMap = {};
        plantResult.forEach(row => {
            if (row.plant_id) {
                plantMap[String(row.plant_id).trim()] = row.plant_name;
            }
        });

        // Farm Activity only report query
        let groupingSql = '';
        if (period === 'monthly') {
            groupingSql = "TO_CHAR(DATE_TRUNC('month', fa.date::date), 'YYYY-MM') AS period_date";
        } else if (period === 'weekly') {
            groupingSql = "TO_CHAR(DATE_TRUNC('week', fa.date::date), 'YYYY-MM-DD') AS period_date";
        } else {
            groupingSql = "TO_CHAR(fa.date::date, 'YYYY-MM-DD') AS period_date";
        }

        const { reason } = req.query;
        let reasonFilterSql = '';
        let reportQueryParams = [fromDate, toDate];
        if (reason && reason !== '__ALL__' && String(reason).trim()) {
            reportQueryParams.push(`%${String(reason).trim().toLowerCase()}%`);
            reasonFilterSql = `AND LOWER(COALESCE(fa.reason, '')) LIKE $${reportQueryParams.length}`;
        }

        const reportDetailsQuery = `
            SELECT 
                ${groupingSql},
                fa.plant,
                COUNT(*)::int AS posted,
                COUNT(DISTINCT fa.user_id)::int AS user_count,
                STRING_AGG(DISTINCT COALESCE(fa.user_id, 'unknown'), ', ') AS usernames,
                SUM(COALESCE(fa.mortality::numeric, 0))::int AS total_mortality,
                STRING_AGG(DISTINCT NULLIF(TRIM(fa.reason), ''), ', ') AS mortality_reasons
            FROM broiler.farm_activity fa
            WHERE fa.date::date BETWEEN $1::date AND $2::date ${reasonFilterSql}
            GROUP BY period_date, fa.plant
            ORDER BY period_date DESC, fa.plant ASC;
        `;

        const reportDetails = await query(reportDetailsQuery, reportQueryParams);

        // Summary Metrics from farm_activity only
        const [totalEntriesResult] = await query(
            `SELECT COUNT(*)::int AS count FROM broiler.farm_activity WHERE date::date BETWEEN $1::date AND $2::date`,
            [fromDate, toDate]
        );
        const [activeUsersResult] = await query(
            `SELECT COUNT(DISTINCT user_id)::int AS count FROM broiler.farm_activity WHERE date::date BETWEEN $1::date AND $2::date`,
            [fromDate, toDate]
        );
        const [loginsResult] = await query(
            `SELECT COUNT(*)::int AS total_logins, COUNT(DISTINCT l.username)::int AS unique_users 
             FROM public.user_login_logs l 
             WHERE l.login_time::date BETWEEN $1::date AND $2::date
               AND l.username IN (SELECT d.username FROM public.driver d WHERE (d.category = 'Broiler' OR d.category IS NULL OR d.category = ''))`,
            [fromDate, toDate]
        );

        const summary = {
            active_users: activeUsersResult?.count || 0,
            total_entries: totalEntriesResult?.count || 0,
            total_logins: loginsResult?.total_logins || 0,
            unique_login_users: loginsResult?.unique_users || 0
        };

        // Fetch user mappings to display Full Name (username)
        const drivers = await query("SELECT username, fullname FROM public.driver");
        const admins = await query("SELECT username, first_name, last_name FROM public.admin");
        
        const userMap = {};
        drivers.forEach(d => {
            if (d.username) {
                userMap[String(d.username).trim().toLowerCase()] = d.fullname;
            }
        });
        admins.forEach(a => {
            if (a.username) {
                userMap[String(a.username).trim().toLowerCase()] = `${a.first_name || ''} ${a.last_name || ''}`.trim();
            }
        });

        // Enrich plant names & user fullnames
        const enrichedReportDetails = reportDetails.map(row => {
            const plantKey = String(row.plant || '').trim();
            
            let displayNames = '';
            if (row.usernames) {
                displayNames = row.usernames.split(', ').map(username => {
                    const cleanUsername = username.trim();
                    const fullname = userMap[cleanUsername.toLowerCase()];
                    if (fullname && fullname.toLowerCase() !== cleanUsername.toLowerCase()) {
                        return `${fullname} (${cleanUsername})`;
                    }
                    return cleanUsername;
                }).join(', ');
            }

            return {
                ...row,
                plant_name: plantMap[plantKey] || row.plant || 'Unknown Plant',
                usernames: displayNames
            };
        });

        // 3. Weekly/Monthly Login details breakdown
        let loginGroupingSql = '';
        if (period === 'monthly') {
            loginGroupingSql = "TO_CHAR(DATE_TRUNC('month', login_time), 'YYYY-MM') AS period_date";
        } else if (period === 'weekly') {
            loginGroupingSql = "TO_CHAR(DATE_TRUNC('week', login_time), 'YYYY-MM-DD') AS period_date";
        } else {
            loginGroupingSql = "TO_CHAR(login_time, 'YYYY-MM-DD') AS period_date";
        }

        const loginDetailsQuery = `
            SELECT 
                ${loginGroupingSql},
                COUNT(*)::int AS login_count,
                COUNT(DISTINCT l.username)::int AS user_count
            FROM public.user_login_logs l
            WHERE l.login_time::date BETWEEN $1 AND $2
              AND l.username IN (SELECT d.username FROM public.driver d WHERE (d.category = 'Broiler' OR d.category IS NULL OR d.category = ''))
            GROUP BY period_date
            ORDER BY period_date DESC;
        `;
        const loginDetails = await query(loginDetailsQuery, [fromDate, toDate]);

        // 4. Daily Trip & Travel details (Start KM & End KM per user per day)
        const serverBaseUrl = publicServerUrl();
        const parsePhotoUrl = (rawPhotos, defaultName = 'photo.jpg') => {
            if (typeof rawPhotos === 'string') {
                try { rawPhotos = JSON.parse(rawPhotos); } catch (_) { rawPhotos = rawPhotos ? [rawPhotos] : []; }
            }
            if (rawPhotos && !Array.isArray(rawPhotos) && typeof rawPhotos === 'object') rawPhotos = [rawPhotos];
            else if (!Array.isArray(rawPhotos)) rawPhotos = rawPhotos ? [rawPhotos] : [];

            return rawPhotos.map(photo => {
                if (typeof photo === 'string') {
                    if (photo.startsWith('http://') || photo.startsWith('https://') || photo.startsWith('data:')) {
                        return { url: photo, name: photo.split('/').pop() || defaultName };
                    }
                    const cleanPath = photo.replace(/^\/+/, '');
                    return { url: serverBaseUrl ? `${serverBaseUrl}/${cleanPath}` : `/${cleanPath}`, name: cleanPath.split('/').pop() || defaultName };
                }
                if (photo && typeof photo === 'object') {
                    let photoUrl = photo.url || photo.path || photo.publicUrl || '';
                    if (!photoUrl && photo.base64) photoUrl = photo.base64.startsWith('data:') ? photo.base64 : `data:image/jpeg;base64,${photo.base64}`;
                    if (!photoUrl && photo.fileName) photoUrl = serverBaseUrl ? `${serverBaseUrl}/uploads/broiler/${photo.fileName}` : `/uploads/broiler/${photo.fileName}`;
                    if (!photoUrl && photo.uri) {
                        if (photo.uri.startsWith('http://') || photo.uri.startsWith('https://') || photo.uri.startsWith('data:')) photoUrl = photo.uri;
                        else {
                            const fname = photo.fileName || photo.uri.split('/').pop();
                            if (fname) photoUrl = serverBaseUrl ? `${serverBaseUrl}/uploads/broiler/${fname}` : `/uploads/broiler/${fname}`;
                        }
                    }
                    return { ...photo, url: photoUrl, name: photo.fileName || photo.name || defaultName, fileSize: photo.fileSize || photo.size, width: photo.width, height: photo.height, type: photo.type || 'image/jpeg' };
                }
                return null;
            }).filter(Boolean);
        };

        const tripDetailsQuery = `
            SELECT 
                ${groupingSql},
                fa.user_id,
                fa.plant,
                COALESCE(NULLIF(TRIM(fa.vehicle_no), ''), '-') AS vehicle_no,
                NULLIF(TRIM(fa.start_km::text), '') AS start_km,
                NULLIF(TRIM(fa.end_km::text), '') AS end_km,
                NULLIF(TRIM(fa.in_time::text), '') AS in_time,
                NULLIF(TRIM(fa.out_time::text), '') AS out_time,
                fa.upload_start_km,
                fa.upload_end_km,
                fa.farmer,
                fa.created_at
            FROM broiler.farm_activity fa
            WHERE fa.date::date BETWEEN $1::date AND $2::date
              AND (
                (fa.start_km IS NOT NULL AND TRIM(fa.start_km::text) != '' AND fa.start_km::text != '0' AND fa.start_km::text != '0.00')
                OR (fa.end_km IS NOT NULL AND TRIM(fa.end_km::text) != '' AND fa.end_km::text != '0' AND fa.end_km::text != '0.00')
                OR (fa.vehicle_no IS NOT NULL AND TRIM(fa.vehicle_no) != '' AND fa.vehicle_no != '-')
                OR (fa.upload_start_km IS NOT NULL AND fa.upload_start_km::text != '[]')
                OR (fa.upload_end_km IS NOT NULL AND fa.upload_end_km::text != '[]')
              )
            ORDER BY period_date DESC, fa.user_id ASC, fa.created_at DESC;
        `;
        const rawTripRows = await query(tripDetailsQuery, [fromDate, toDate]);

        // Deduplicate per (period_date, user_id): 1 trip record per user per day
        const tripMap = new Map();
        rawTripRows.forEach(row => {
            const key = `${row.period_date}_${String(row.user_id || '').toLowerCase()}`;
            const farmerCode = (row.farmer || '').trim();

            if (!tripMap.has(key)) {
                const uId = String(row.user_id || '').trim().toLowerCase();
                const startKmPhotos = parsePhotoUrl(row.upload_start_km, 'start_km_photo.jpg');
                const endKmPhotos = parsePhotoUrl(row.upload_end_km, 'end_km_photo.jpg');
                const numStart = Number(row.start_km);
                const numEnd = Number(row.end_km);
                const runningKm = (row.start_km && row.end_km && numEnd > 0)
                    ? (numEnd >= numStart ? (numEnd - numStart).toFixed(2) : Math.abs(numEnd - numStart).toFixed(2))
                    : null;

                tripMap.set(key, {
                    period_date: row.period_date,
                    user_id: row.user_id,
                    user_display_name: userMap[uId] || row.user_id || 'Unknown',
                    plant: row.plant,
                    plant_name: plantMap[String(row.plant).trim()] || row.plant || '-',
                    vehicle_no: row.vehicle_no || '-',
                    start_km: row.start_km || null,
                    end_km: row.end_km || null,
                    running_km: runningKm,
                    in_time: row.in_time || null,
                    out_time: row.out_time || null,
                    start_km_photos: startKmPhotos,
                    start_km_photo_url: startKmPhotos.length > 0 ? startKmPhotos[0].url : null,
                    end_km_photos: endKmPhotos,
                    end_km_photo_url: endKmPhotos.length > 0 ? endKmPhotos[0].url : null,
                    farms: farmerCode ? [farmerCode] : [],
                });
            } else {
                const existing = tripMap.get(key);
                if (farmerCode && !existing.farms.includes(farmerCode)) {
                    existing.farms.push(farmerCode);
                }
            }
        });
        const enrichedTripDetails = Array.from(tripMap.values());

        res.status(200).json({
            status: true,
            data: {
                summary,
                reportDetails: enrichedReportDetails,
                loginDetails,
                tripDetails: enrichedTripDetails,
                available_mortality_reasons: (await query(`SELECT DISTINCT NULLIF(TRIM(reason), '') AS reason FROM broiler.farm_activity WHERE date::date BETWEEN $1::date AND $2::date AND reason IS NOT NULL AND TRIM(reason) != '' ORDER BY reason ASC`, [fromDate, toDate])).map(r => r.reason).filter(Boolean),
                fromDate,
                toDate,
                period
            }
        });

    } catch (error) {
        console.error("Error fetching broiler dashboard reports: ", error);
        res.status(500).json({
            status: false,
            message: "Error fetching broiler dashboard reports",
            error: error.message
        });
    }
};

exports.getBroilerFarmActivityDetails = async (req, res) => {
    try {
        const { date, plant, period = 'daily' } = req.query;

        if (!date || !plant) {
            return res.status(400).json({
                status: false,
                message: "date and plant are required query parameters"
            });
        }

        // Fetch plant name
        const plantResult = await query(
            "SELECT plant_name FROM broiler.plant WHERE plant_id = $1 LIMIT 1",
            [plant]
        );
        const plantName = plantResult.length > 0 ? plantResult[0].plant_name : plant;

        // Fetch all farm activity entries for this date and plant
        console.log('[BroilerFarmActivity] Querying date:', date, 'plant:', plant, 'period:', period);

        let dateCondition = '';
        if (period === 'monthly') {
            dateCondition = "TO_CHAR(DATE_TRUNC('month', fa.date::date), 'YYYY-MM') = $1";
        } else if (period === 'weekly') {
            dateCondition = "TO_CHAR(DATE_TRUNC('week', fa.date::date), 'YYYY-MM-DD') = $1";
        } else {
            dateCondition = "TO_CHAR(fa.date::date, 'YYYY-MM-DD') = $1";
        }

        const { reason: farmReason } = req.query;
        let farmReasonFilterSql = '';
        let farmQueryParams = [date, String(plant)];
        if (farmReason && farmReason !== '__ALL__' && String(farmReason).trim()) {
            farmQueryParams.push(`%${String(farmReason).trim().toLowerCase()}%`);
            farmReasonFilterSql = `AND LOWER(COALESCE(fa.reason, '')) LIKE $${farmQueryParams.length}`;
        }

        const entries = await query(`
            SELECT 
                fa.id,
                fa.date,
                fa.plant,
                fa.farmer,
                fa.batch,
                fa.age,
                fa.housed,
                fa.stock,
                fa.mortality,
                fa.upload_mortality,
                fa.cum_mortality_count,
                fa.cum_mortality_percentage,
                fa.body_weight,
                fa.farm_maintenance AS farms_maintenance,
                fa.litter_quality,
                fa.drinker_cleaning,
                fa.material,
                fa.quantity_bags,
                fa.stock_bags,
                fa.cum_feed,
                fa.total_feed,
                fa.in_time,
                fa.out_time,
                fa.vehicle_no,
                fa.start_km,
                fa.upload_start_km,
                fa.end_km,
                fa.upload_end_km,
                fa.running_km,
                fa.total_farms,
                fa.reason,
                fa.reason AS mortality_reason,
                fa.treatment,
                fa.user_id,
                fa.sap_status,
                fa.created_at,
                fa.materials,
                fa.upload_material
            FROM broiler.farm_activity fa
            WHERE ${dateCondition} AND fa.plant::text = $2::text ${farmReasonFilterSql}
            ORDER BY fa.farmer ASC, fa.created_at DESC
        `, farmQueryParams);
        console.log('[BroilerFarmActivity] Found entries:', entries.length);
        // Build user mapping for display names
        const drivers = await query("SELECT username, fullname FROM public.driver");
        const admins = await query("SELECT username, first_name, last_name FROM public.admin");
        
        const userMap = {};
        drivers.forEach(d => {
            if (d.username) {
                userMap[String(d.username).trim().toLowerCase()] = d.fullname;
            }
        });
        admins.forEach(a => {
            if (a.username) {
                userMap[String(a.username).trim().toLowerCase()] = `${a.first_name || ''} ${a.last_name || ''}`.trim();
            }
        });

        // Fetch farmer names from broiler.farmer, broiler.farmer_location, public.farmers, and SAP API
        let farmerMap = {};
        const addFarmerVariantKeys = (code, name) => {
            if (!code || !name) return;
            const strCode = String(code).trim();
            if (!strCode) return;

            const lower = strCode.toLowerCase();
            if (!farmerMap[lower]) farmerMap[lower] = name;

            const noLeadingZeros = lower.replace(/^0+/, '');
            if (noLeadingZeros && !farmerMap[noLeadingZeros]) farmerMap[noLeadingZeros] = name;

            if (lower.startsWith('fsz')) {
                const afterFsz = lower.slice(3).replace(/^0+/, '');
                if (afterFsz) {
                    if (!farmerMap[afterFsz]) farmerMap[afterFsz] = name;
                    if (!farmerMap[`fsz${afterFsz}`]) farmerMap[`fsz${afterFsz}`] = name;
                    if (!farmerMap[`fsz${afterFsz.padStart(5, '0')}`]) farmerMap[`fsz${afterFsz.padStart(5, '0')}`] = name;
                }
            } else {
                const digitsOnly = lower.replace(/\D/g, '');
                if (digitsOnly) {
                    const cleanDigits = digitsOnly.replace(/^0+/, '');
                    if (cleanDigits) {
                        if (!farmerMap[cleanDigits]) farmerMap[cleanDigits] = name;
                        if (!farmerMap[`fsz${cleanDigits}`]) farmerMap[`fsz${cleanDigits}`] = name;
                        if (!farmerMap[`fsz${cleanDigits.padStart(5, '0')}`]) farmerMap[`fsz${cleanDigits.padStart(5, '0')}`] = name;
                        if (!farmerMap[cleanDigits.padStart(10, '0')]) farmerMap[cleanDigits.padStart(10, '0')] = name;
                    }
                }
            }
        };

        // 1. Fetch from broiler.farmer table
        try {
            const farmers = await query(`
                SELECT farmer_supplier, farmer_no, farmer_name
                FROM broiler.farmer
            `);
            farmers.forEach(f => {
                const name = f.farmer_name;
                if (f.farmer_supplier) addFarmerVariantKeys(f.farmer_supplier, name);
                if (f.farmer_no) addFarmerVariantKeys(f.farmer_no, name);
            });
        } catch (e) {
            console.warn("Notice: broiler.farmer table lookup:", e.message);
        }

        // 2. Fetch from broiler.farmer_location table
        try {
            const locFarmers = await query("SELECT farmer_supplier, farmer_no, farmer_name FROM broiler.farmer_location");
            locFarmers.forEach(f => {
                if (f.farmer_supplier) addFarmerVariantKeys(f.farmer_supplier, f.farmer_name);
                if (f.farmer_no) addFarmerVariantKeys(f.farmer_no, f.farmer_name);
            });
        } catch (e) {
            // farmer_location table may not exist
        }

        // 3. Fetch from public.farmers table as fallback
        try {
            const pubFarmers = await query("SELECT farmer_id, name, code FROM public.farmers");
            pubFarmers.forEach(f => {
                if (f.farmer_id) addFarmerVariantKeys(f.farmer_id, f.name);
                if (f.code) addFarmerVariantKeys(f.code, f.name);
            });
        } catch (e) {
            // public.farmers table may not exist
        }

        // 4. Fetch from SAP API /zdaily_mor if SAP base URL configured
        if (process.env.BROILER_SAP_BASE_URL) {
            try {
                const axios = require('axios');
                const morUrl = `${process.env.BROILER_SAP_BASE_URL}/zdaily_mor?sap-client=500`;
                const morRes = await axios.get(morUrl, {
                    auth: {
                        username: process.env.BROILER_SAP_USERNAME,
                        password: process.env.BROILER_SAP_PASSWORD
                    },
                    timeout: 5000
                });
                if (morRes.status === 200 && Array.isArray(morRes.data)) {
                    morRes.data.forEach(f => {
                        const name = f.name1;
                        const location = [f.street, f.street2, f.zzlineN].filter(Boolean).map(s => String(s).trim()).filter(Boolean).join(' ');
                        const fullFarmerName = (name && location && !name.includes('-')) ? `${name} - ${location}` : (name || location);
                        if (f.lifnr) addFarmerVariantKeys(f.lifnr, fullFarmerName);
                        if (f.kunnr) addFarmerVariantKeys(f.kunnr, fullFarmerName);
                    });
                }
            } catch (e) {
                console.warn("SAP daily_mor lookup fallback error:", e.message);
            }
        }

        // Enrich entries with display names
        // Track first entry per user_id for trip-level photos (start_km, end_km)
        // A driver visits multiple farms per day -- start/end KM photo is per trip (per user per day), not per farm
        const seenTripUsers = new Set();
        const enrichedEntries = entries.map(entry => {
            const userId = entry.user_id ? String(entry.user_id).trim().toLowerCase() : '';
            const fullname = userMap[userId];

            const rawFarmer = entry.farmer ? String(entry.farmer).trim() : '';
            const farmerKey = rawFarmer.toLowerCase();

            let farmerName = '';
            if (farmerKey) {
                const digits = farmerKey.replace(/\D/g, '').replace(/^0+/, '');
                farmerName = farmerMap[farmerKey] ||
                             farmerMap[farmerKey.replace(/^0+/, '')] ||
                             farmerMap[farmerKey.replace(/^fsz0*/, '')] ||
                             (digits ? farmerMap[digits] : '') ||
                             (digits ? farmerMap[`fsz${digits}`] : '') ||
                             (digits ? farmerMap[`fsz${digits.padStart(5, '0')}`] : '') ||
                             (digits ? farmerMap[digits.padStart(10, '0')] : '') ||
                             '';
            }

            const serverBaseUrl = publicServerUrl();

            const formatPhotoArray = (rawPhotos, defaultName = 'photo.jpg') => {
                if (typeof rawPhotos === 'string') {
                    try {
                        rawPhotos = JSON.parse(rawPhotos);
                    } catch (_) {
                        rawPhotos = rawPhotos ? [rawPhotos] : [];
                    }
                }
                if (rawPhotos && !Array.isArray(rawPhotos) && typeof rawPhotos === 'object') {
                    rawPhotos = [rawPhotos];
                } else if (!Array.isArray(rawPhotos)) {
                    rawPhotos = rawPhotos ? [rawPhotos] : [];
                }

                return rawPhotos.map(photo => {
                    if (typeof photo === 'string') {
                        if (photo.startsWith('http://') || photo.startsWith('https://') || photo.startsWith('data:')) {
                            return { url: photo, name: photo.split('/').pop() || defaultName };
                        }
                        const cleanPath = photo.replace(/^\/+/, '');
                        return {
                            url: serverBaseUrl ? `${serverBaseUrl}/${cleanPath}` : `/${cleanPath}`,
                            name: cleanPath.split('/').pop() || defaultName
                        };
                    }
                    if (photo && typeof photo === 'object') {
                        let photoUrl = photo.url || photo.path || photo.publicUrl || '';
                        if (!photoUrl && photo.base64) {
                            photoUrl = photo.base64.startsWith('data:') ? photo.base64 : `data:image/jpeg;base64,${photo.base64}`;
                        }
                        if (!photoUrl && photo.fileName) {
                            photoUrl = serverBaseUrl ? `${serverBaseUrl}/uploads/broiler/${photo.fileName}` : `/uploads/broiler/${photo.fileName}`;
                        }
                        if (!photoUrl && photo.uri) {
                            if (photo.uri.startsWith('http://') || photo.uri.startsWith('https://') || photo.uri.startsWith('data:')) {
                                photoUrl = photo.uri;
                            } else {
                                const fname = photo.fileName || photo.uri.split('/').pop();
                                if (fname) {
                                    photoUrl = serverBaseUrl ? `${serverBaseUrl}/uploads/broiler/${fname}` : `/uploads/broiler/${fname}`;
                                }
                            }
                        }
                        return {
                            ...photo,
                            url: photoUrl,
                            name: photo.fileName || photo.name || (photoUrl ? photoUrl.split('/').pop() : defaultName),
                            fileSize: photo.fileSize || photo.size,
                            width: photo.width,
                            height: photo.height,
                            type: photo.type || 'image/jpeg',
                            uri: photo.uri || null,
                            originalPath: photo.originalPath || null
                        };
                    }
                    return null;
                }).filter(Boolean);
            };

            const mortalityPhotos = formatPhotoArray(entry.upload_mortality, 'mortality_photo.jpg');
            const materialPhotos = formatPhotoArray(entry.upload_material, 'material_photo.jpg');

            // Start KM and End KM are trip-level (one per user per day).
            // Only assign them to the FIRST entry for this user to avoid duplication.
            const tripUserKey = (entry.user_id || '').trim().toLowerCase();
            const isFirstTripEntry = !seenTripUsers.has(tripUserKey);
            if (tripUserKey) seenTripUsers.add(tripUserKey);

            const startKmPhotos = isFirstTripEntry ? formatPhotoArray(entry.upload_start_km, 'start_km_photo.jpg') : [];
            const endKmPhotos = isFirstTripEntry ? formatPhotoArray(entry.upload_end_km, 'end_km_photo.jpg') : [];
            const startKmVal = isFirstTripEntry ? (entry.start_km || null) : null;
            const endKmVal = isFirstTripEntry ? (entry.end_km || null) : null;

            return {
                ...entry,
                user_display_name: fullname || entry.user_id || 'unknown',
                farmer_name: farmerName,
                photos: mortalityPhotos,
                photo_url: mortalityPhotos.length > 0 ? mortalityPhotos[0].url : null,
                material_photos: materialPhotos,
                material_photo_url: materialPhotos.length > 0 ? materialPhotos[0].url : null,
                start_km_photos: startKmPhotos,
                start_km_photo_url: startKmPhotos.length > 0 ? startKmPhotos[0].url : null,
                end_km_photos: endKmPhotos,
                end_km_photo_url: endKmPhotos.length > 0 ? endKmPhotos[0].url : null,
                start_km: startKmVal,
                end_km: endKmVal,
                // Null out raw fields for non-first-trip entries so frontend doesn't show duplicated KM photos
                upload_start_km: isFirstTripEntry ? entry.upload_start_km : null,
                upload_end_km: isFirstTripEntry ? entry.upload_end_km : null,
                is_first_trip_entry: isFirstTripEntry,
            };
        });

        // Summary stats
        const summaryStats = {
            total_entries: entries.length,
            unique_farmers: [...new Set(entries.map(e => e.farmer).filter(Boolean))].length,
            total_mortality: entries.reduce((sum, e) => sum + (Number(e.mortality) || 0), 0),
            avg_body_weight: entries.length > 0
                ? (entries.reduce((sum, e) => sum + (Number(e.body_weight) || 0), 0) / entries.filter(e => Number(e.body_weight) > 0).length || 0).toFixed(2)
                : 0,
            total_stock: entries.reduce((sum, e) => sum + (Number(e.stock) || 0), 0),
            total_housed: entries.reduce((sum, e) => sum + (Number(e.housed) || 0), 0),
            total_feed_bags: entries.reduce((sum, e) => sum + (Number(e.quantity_bags) || 0), 0),
        };

        const serverBaseUrl = publicServerUrl();
        const formatPhotoArrayTrip = (rawPhotos, defaultName = 'photo.jpg') => {
            if (typeof rawPhotos === 'string') {
                try { rawPhotos = JSON.parse(rawPhotos); } catch (_) { rawPhotos = rawPhotos ? [rawPhotos] : []; }
            }
            if (rawPhotos && !Array.isArray(rawPhotos) && typeof rawPhotos === 'object') rawPhotos = [rawPhotos];
            else if (!Array.isArray(rawPhotos)) rawPhotos = rawPhotos ? [rawPhotos] : [];

            return rawPhotos.map(photo => {
                if (typeof photo === 'string') {
                    if (photo.startsWith('http://') || photo.startsWith('https://') || photo.startsWith('data:')) {
                        return { url: photo, name: photo.split('/').pop() || defaultName };
                    }
                    const cleanPath = photo.replace(/^\/+/, '');
                    return { url: serverBaseUrl ? `${serverBaseUrl}/${cleanPath}` : `/${cleanPath}`, name: cleanPath.split('/').pop() || defaultName };
                }
                if (photo && typeof photo === 'object') {
                    let photoUrl = photo.url || photo.path || photo.publicUrl || '';
                    if (!photoUrl && photo.base64) photoUrl = photo.base64.startsWith('data:') ? photo.base64 : `data:image/jpeg;base64,${photo.base64}`;
                    if (!photoUrl && photo.fileName) photoUrl = serverBaseUrl ? `${serverBaseUrl}/uploads/broiler/${photo.fileName}` : `/uploads/broiler/${photo.fileName}`;
                    if (!photoUrl && photo.uri) {
                        if (photo.uri.startsWith('http://') || photo.uri.startsWith('https://') || photo.uri.startsWith('data:')) photoUrl = photo.uri;
                        else {
                            const fname = photo.fileName || photo.uri.split('/').pop();
                            if (fname) photoUrl = serverBaseUrl ? `${serverBaseUrl}/uploads/broiler/${fname}` : `/uploads/broiler/${fname}`;
                        }
                    }
                    return { ...photo, url: photoUrl, name: photo.fileName || photo.name || defaultName, fileSize: photo.fileSize || photo.size, width: photo.width, height: photo.height, type: photo.type || 'image/jpeg' };
                }
                return null;
            }).filter(Boolean);
        };

        // Build trip_drivers: one entry per unique user, with their trip-level KM data
        const trip_drivers = enrichedEntries
            .filter(e => e.is_first_trip_entry)
            .map(e => {
                const startKmPhotos = e.start_km_photos || [];
                const endKmPhotos = e.end_km_photos || [];
                const runningKm = (e.start_km && e.end_km)
                    ? (Number(e.end_km) - Number(e.start_km)).toFixed(2)
                    : (e.running_km || null);
                return {
                    user_id: e.user_id,
                    user_display_name: e.user_display_name || e.user_id || 'Unknown',
                    vehicle_no: e.vehicle_no || '-',
                    start_km: e.start_km || null,
                    end_km: e.end_km || null,
                    running_km: runningKm,
                    in_time: e.in_time || null,
                    out_time: e.out_time || null,
                    start_km_photos: startKmPhotos,
                    start_km_photo_url: startKmPhotos.length > 0 ? startKmPhotos[0].url : null,
                    end_km_photos: endKmPhotos,
                    end_km_photo_url: endKmPhotos.length > 0 ? endKmPhotos[0].url : null,
                };
            });

        // Keep legacy tripInfo for backward compat (first driver)
        const tripInfo = trip_drivers.length > 0 ? trip_drivers[0] : {};

        res.status(200).json({
            status: true,
            data: {
                plant,
                plant_name: plantName,
                date,
                summary: summaryStats,
                trip: tripInfo,
                trip_drivers: trip_drivers,
                entries: enrichedEntries
            }
        });

    } catch (error) {
        console.error("Error fetching farm activity details: ", error);
        res.status(500).json({
            status: false,
            message: "Error fetching farm activity details",
            error: error.message
        });
    }
};


exports.getBroilerLoginDetails = async (req, res) => {
    try {
        const { date, period = 'daily' } = req.query;

        if (!date) {
            return res.status(400).json({
                status: false,
                message: "date is a required query parameter"
            });
        }

        let dateCondition = '';
        if (period === 'monthly') {
            dateCondition = "TO_CHAR(DATE_TRUNC('month', l.login_time), 'YYYY-MM') = $1";
        } else if (period === 'weekly') {
            dateCondition = "TO_CHAR(DATE_TRUNC('week', l.login_time), 'YYYY-MM-DD') = $1";
        } else {
            dateCondition = "TO_CHAR(l.login_time::date, 'YYYY-MM-DD') = $1";
        }

        // Fetch plant mapping
        const plantResult = await query("SELECT plant_id, plant_name FROM broiler.plant");
        const plantMap = {};
        plantResult.forEach(row => {
            if (row.plant_id) {
                plantMap[String(row.plant_id).trim()] = row.plant_name;
            }
        });

        // Fetch mobile driver user maps (Mobile users only) with plant_id
        const drivers = await query("SELECT username, fullname, role, category, plant_id FROM public.driver WHERE (category = 'Broiler' OR category IS NULL OR category = '')");
        
        const userMap = {};
        drivers.forEach(d => {
            if (d.username) {
                const pKey = String(d.plant_id || '').trim();
                let plantName = '-';
                if (pKey) {
                    if (pKey.toLowerCase() === 'all') {
                        plantName = 'All Plants';
                    } else {
                        plantName = plantMap[pKey] || pKey;
                    }
                }

                userMap[String(d.username).trim().toLowerCase()] = {
                    fullname: d.fullname || d.username,
                    role: d.role || 'Supervisor',
                    category: d.category || 'Broiler',
                    plant_id: d.plant_id || null,
                    plant_name: plantName
                };
            }
        });

        // 1. Grouped by mobile user for clean summarized view
        const userSummarySql = `
            SELECT 
                l.username,
                COUNT(*)::int AS login_count,
                MIN(l.login_time) AS first_login,
                MAX(l.login_time) AS last_login,
                ARRAY_AGG(TO_CHAR(l.login_time, 'HH12:MI AM') ORDER BY l.login_time ASC) AS login_times
            FROM public.user_login_logs l
            WHERE ${dateCondition}
              AND l.username IN (SELECT d.username FROM public.driver d WHERE (d.category = 'Broiler' OR d.category IS NULL OR d.category = ''))
            GROUP BY l.username
            ORDER BY last_login DESC;
        `;
        const userSummaryRows = await query(userSummarySql, [date]);

        const users = userSummaryRows.map(row => {
            const uKey = String(row.username || '').trim().toLowerCase();
            const meta = userMap[uKey] || {};
            return {
                username: row.username,
                fullname: meta.fullname || row.username,
                role: meta.role || 'Supervisor',
                category: meta.category || 'Broiler',
                plant_id: meta.plant_id || null,
                plant_name: meta.plant_name || '-',
                login_count: row.login_count,
                first_login: row.first_login,
                last_login: row.last_login,
                login_times: row.login_times || []
            };
        });

        // 2. All individual mobile login events
        const individualLoginsSql = `
            SELECT 
                l.id,
                l.username,
                l.fullname,
                l.role,
                l.category,
                l.login_time,
                TO_CHAR(l.login_time, 'YYYY-MM-DD HH12:MI:SS AM') AS formatted_time,
                TO_CHAR(l.login_time, 'HH12:MI:SS AM') AS time_only
            FROM public.user_login_logs l
            WHERE ${dateCondition}
              AND l.username IN (SELECT d.username FROM public.driver d WHERE (d.category = 'Broiler' OR d.category IS NULL OR d.category = ''))
            ORDER BY l.login_time DESC;
        `;
        const allLogins = await query(individualLoginsSql, [date]);
        const enrichedLogins = allLogins.map(l => {
            const uKey = String(l.username || '').trim().toLowerCase();
            const meta = userMap[uKey] || {};
            return {
                ...l,
                fullname: meta.fullname || l.fullname || l.username,
                role: meta.role || l.role || 'Supervisor',
                category: meta.category || l.category || 'Broiler',
                plant_id: meta.plant_id || null,
                plant_name: meta.plant_name || '-'
            };
        });

        return res.status(200).json({
            status: true,
            data: {
                date,
                period,
                total_logins: enrichedLogins.length,
                unique_users: users.length,
                users,
                allLogins: enrichedLogins
            }
        });

    } catch (error) {
        console.error("Error fetching broiler login details: ", error);
        res.status(500).json({
            status: false,
            message: "Error fetching broiler login details",
            error: error.message
        });
    }
};

exports.getPoTruckSummary = async (req, res) => {
    try {
        const { from, to } = req.query;

        let dateFilter = '';
        let dateFilterDc = '';
        if (from && to) {
            dateFilter = `WHERE DATE(p.created_at) BETWEEN '${from}' AND '${to}'`;
            dateFilterDc = `AND DATE(dc.created_at) BETWEEN '${from}' AND '${to}'`;
        }

        const result = await query(`
            SELECT
                p.id AS po_id,
                p.po_no,
                p.rr_no,
                p.status AS po_status,
                s.name AS supplier_name,
                (
                    SELECT STRING_AGG(material_item->>'name', ', ')
                    FROM jsonb_array_elements(p.materials::jsonb) AS material_item
                ) AS material_names,
                COUNT(dc.id) AS total_trucks,
                COUNT(DISTINCT UPPER(TRIM(dc.truck_no))) FILTER (WHERE dc.truck_no IS NOT NULL AND TRIM(dc.truck_no) != '') AS distinct_trucks,
                COALESCE(
                    JSON_AGG(
                        JSON_BUILD_OBJECT(
                            'dc_id', dc.id,
                            'truck_no', TRIM(dc.truck_no),
                            'doc_no', dc.doc_no,
                            'token_no', dc.token_no,
                            'status', dc.status,
                            'is_arrived', dc.is_arrived,
                            'created_at', TO_CHAR(dc.created_at, 'DD-Mon-YYYY HH12:MI AM')
                        ) ORDER BY dc.created_at DESC
                    ) FILTER (WHERE dc.id IS NOT NULL),
                    '[]'
                ) AS trucks
            FROM po p
            JOIN supplier s ON p.supplier__id = s.id
            LEFT JOIN delivery_challan dc ON dc.rr_no = p.rr_no ${dateFilterDc}
            ${dateFilter}
            GROUP BY p.id, p.po_no, p.rr_no, s.name, p.materials, p.created_at
            ORDER BY p.created_at DESC;
        `);

        return res.status(200).json({
            status: true,
            data: result
        });

    } catch (error) {
        console.error('Error fetching PO truck summary:', error);
        return res.status(500).json({
            status: false,
            message: 'Error fetching PO truck summary',
            error: error.message
        });
    }
};




exports.getDashboardModalDetails = async (req, res) => {
    try {
        const { type, from, to } = req.query;

        let dateFilterDc = '';
        if (from && to) {
            dateFilterDc = `AND DATE(dc.created_at) BETWEEN '${from}' AND '${to}'`;
        }

        let data = [];

        if (type === 'po') {
            const poDateFilter = from && to ? `WHERE DATE(p.created_at) BETWEEN '${from}' AND '${to}'` : '';
            data = await query(`
                SELECT 
                    p.id,
                    p.po_no,
                    p.rr_no,
                    p.status,
                    TO_CHAR(p.po_date, 'DD-Mon-YYYY') AS po_date,
                    TO_CHAR(p.created_at, 'DD-Mon-YYYY') AS created_at,
                    s.name AS supplier_name,
                    (
                        SELECT STRING_AGG(material_item->>'name', ', ')
                        FROM jsonb_array_elements(p.materials::jsonb) AS material_item
                    ) AS material_names,
                    COUNT(dc.id) AS total_trucks,
                    COUNT(DISTINCT UPPER(TRIM(dc.truck_no))) FILTER (WHERE dc.truck_no IS NOT NULL AND TRIM(dc.truck_no) != '') AS distinct_trucks
                FROM po p
                LEFT JOIN supplier s ON p.supplier__id = s.id
                LEFT JOIN delivery_challan dc ON dc.rr_no = p.rr_no ${dateFilterDc}
                ${poDateFilter}
                GROUP BY p.id, p.po_no, p.rr_no, p.status, p.po_date, p.created_at, s.name, p.materials
                ORDER BY p.created_at DESC;
            `);
        } else if (type === 'dc') {
            const dcDateFilter = from && to ? `WHERE DATE(dc.created_at) BETWEEN '${from}' AND '${to}'` : '';
            data = await query(`
                SELECT 
                    dc.id,
                    dc.doc_no,
                    UPPER(TRIM(dc.truck_no)) AS truck_no,
                    dc.rr_no,
                    dc.token_no,
                    dc.status,
                    TO_CHAR(dc.created_at, 'DD-Mon-YYYY HH12:MI AM') AS created_at,
                    (
                        SELECT STRING_AGG(material_item->>'name', ', ')
                        FROM jsonb_array_elements(dc.materials::jsonb) AS material_item
                    ) AS material_names
                FROM delivery_challan dc
                ${dcDateFilter}
                ORDER BY dc.created_at DESC;
            `);
        } else if (type === 'supplier') {
            data = await query(`
                SELECT 
                    s.id,
                    s.supplier_id,
                    s.name,
                    s.status,
                    TO_CHAR(s.created_at, 'DD-Mon-YYYY') AS created_at,
                    COUNT(DISTINCT p.id) AS total_pos,
                    COUNT(dc.id) AS total_dcs
                FROM supplier s
                LEFT JOIN po p ON p.supplier__id = s.id
                LEFT JOIN delivery_challan dc ON dc.rr_no = p.rr_no
                GROUP BY s.id, s.supplier_id, s.name, s.status, s.created_at
                ORDER BY s.name ASC;
            `);
        } else if (type === 'truck') {
            const truckDateFilter = from && to ? `AND DATE(dc.created_at) BETWEEN '${from}' AND '${to}'` : '';
            data = await query(`
                SELECT 
                    UPPER(TRIM(dc.truck_no)) AS truck_no,
                    COUNT(dc.id) AS total_trips,
                    TO_CHAR(MAX(dc.created_at), 'DD-Mon-YYYY HH12:MI AM') AS last_trip_date,
                    TO_CHAR(MIN(dc.created_at), 'DD-Mon-YYYY') AS first_trip_date
                FROM delivery_challan dc
                WHERE dc.truck_no IS NOT NULL AND TRIM(dc.truck_no) != ''
                ${truckDateFilter}
                GROUP BY UPPER(TRIM(dc.truck_no))
                ORDER BY total_trips DESC;
            `);
        } else {
            return res.status(400).json({ status: false, message: "Invalid type specified" });
        }

        return res.status(200).json({
            status: true,
            type,
            count: data.length,
            data
        });
    } catch (error) {
        console.error("Error in getDashboardModalDetails:", error);
        return res.status(500).json({
            status: false,
            message: "Failed to fetch dashboard modal details",
            error: error.message
        });
    }
};
